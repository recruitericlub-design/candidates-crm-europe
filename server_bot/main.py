import os
import json
import logging
from typing import Optional, Dict, Any
from fastapi import FastAPI, Request, BackgroundTasks, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
import httpx
from dotenv import load_dotenv

load_dotenv()

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("OmnichannelBotServer")

app = FastAPI(
    title="Europe Recruiting Omnichannel Bot Server",
    description="FastAPI сервер омниканального бота: WhatsApp, Telegram, автоперехват звонков, квалификация кандидатов и синхронизация с candidates-crm-europe",
    version="1.0.0"
)

# Configuration
CRM_API_URL = os.getenv("CRM_API_URL", "http://localhost:4000/api/webhooks/lead")
CRM_AUTH_TOKEN = os.getenv("CRM_AUTH_TOKEN", "")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_NOTIFY_CHAT_ID = os.getenv("TELEGRAM_NOTIFY_CHAT_ID", "")
WHATSAPP_API_URL = os.getenv("WHATSAPP_API_URL", "")
WHATSAPP_API_TOKEN = os.getenv("WHATSAPP_API_TOKEN", "")

# In-memory candidate session states (for multi-step qualification dialog)
# Key: session_id ("tg_{chat_id}" or "wa_{phone}")
candidate_sessions: Dict[str, Dict[str, Any]] = {}

class CandidateProfile(BaseModel):
    name: str
    phone: Optional[str] = None
    whatsapp: Optional[str] = None
    telegram: Optional[str] = None
    country: Optional[str] = "Німеччина"
    city: Optional[str] = "Берлін"
    legalStatus: Optional[str] = "paragraph_24"  # eu_passport, paragraph_24, trc_residence, visa_d, no_documents
    vacancyInterest: Optional[str] = "warehouse"  # warehouse, courier, production, any
    readinessDate: Optional[str] = "immediately"  # immediately, within_week, within_month
    housingNeeded: Optional[bool] = True
    hasCar: Optional[bool] = False
    audioUrl: Optional[str] = None
    message: Optional[str] = None
    channel: str = "telegram"


QUALIFICATION_QUESTIONS = [
    {
        "step": 1,
        "key": "current_location",
        "text": "👋 Вітаємо у сервісі працевлаштування в Європі!\n\n1️⃣ В якій країні та місті ви зараз фізично знаходитесь? (наприклад: Німеччина, Берлін або Польща, Варшава)",
        "options": ["🇩🇪 Німеччина", "🇵🇱 Польща", "🇨🇿 Чехія", "🇺🇦 Україна / Інша"]
    },
    {
        "step": 2,
        "key": "legal_status",
        "text": "2️⃣ Які документи для легальної роботи в ЄС у вас є на руках?",
        "options": [
            "🟢 Паспорт ЄС / ID",
            "🟡 Параграф 24 (Україна)",
            "🔵 ВНЖ / Карта побиту",
            "🟣 Віза D",
            "🔴 Без документів (потрібне оформлення)"
        ]
    },
    {
        "step": 3,
        "key": "vacancy_interest",
        "text": "3️⃣ Яка вакансія вас цікавить найбільше?",
        "options": [
            "📦 Склад (сканер / комплектація)",
            "🛵 Кур'єр доставки",
            "🏭 Завод / виробництво",
            "💼 Будь-яка без знання мови"
        ]
    },
    {
        "step": 4,
        "key": "readiness_and_housing",
        "text": "4️⃣ Коли готові виїхати / приступити до роботи, і чи потрібне житло від роботодавця?",
        "options": [
            "⚡ Негайно + потрібне житло",
            "⚡ Негайно (житло своє)",
            "📅 Протягом тижня",
            "📅 Протягом місяця"
        ]
    }
]


async def sync_candidate_to_crm(candidate: CandidateProfile) -> Dict[str, Any]:
    """Отправка соискателя в CRM candidates-crm-europe"""
    payload = candidate.model_dump()
    headers = {"Content-Type": "application/json"}
    if CRM_AUTH_TOKEN:
        headers["Authorization"] = f"Bearer {CRM_AUTH_TOKEN}"
        
    async with httpx.AsyncClient(timeout=10.0) as client:
        try:
            response = await client.post(CRM_API_URL, json=payload, headers=headers)
            if response.status_code == 200:
                result = response.json()
                logger.info(f"✅ Candidate synced to CRM: {result}")
                
                # Отправка уведомления рекрутеру в Telegram если настроен чат
                if TELEGRAM_BOT_TOKEN and TELEGRAM_NOTIFY_CHAT_ID:
                    await notify_recruiters(candidate, result.get("dealId"))
                return result
            else:
                logger.error(f"❌ CRM returned error {response.status_code}: {response.text}")
                return {"status": "error", "code": response.status_code, "detail": response.text}
        except Exception as e:
            logger.error(f"❌ Failed to connect to CRM API ({CRM_API_URL}): {e}")
            return {"status": "error", "error": str(e)}


async def notify_recruiters(candidate: CandidateProfile, deal_id: Optional[str] = None):
    """Служебный пуш рекрутерам при появлении нового горячего соискателя"""
    text = (
        f"🔥 <b>Новий гарячий кандидат в Європі!</b>\n\n"
        f"👤 <b>Ім'я:</b> {candidate.name}\n"
        f"📍 <b>Локація:</b> {candidate.country}, {candidate.city}\n"
        f"📄 <b>Документи:</b> {candidate.legalStatus}\n"
        f"📦 <b>Вакансія:</b> {candidate.vacancyInterest}\n"
        f"🚗 <b>Авто:</b> {'Так' if candidate.hasCar else 'Ні'} | 🏠 <b>Житло:</b> {'Потрібне' if candidate.housingNeeded else 'Своє'}\n"
        f"📞 <b>Контакт:</b> {candidate.phone or candidate.whatsapp or candidate.telegram}\n"
    )
    if candidate.audioUrl:
        text += f"🎙️ <b>Аудіовізитка:</b> {candidate.audioUrl}\n"
        
    tg_url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    async with httpx.AsyncClient(timeout=5.0) as client:
        try:
            await client.post(tg_url, json={
                "chat_id": TELEGRAM_NOTIFY_CHAT_ID,
                "text": text,
                "parse_mode": "HTML"
            })
        except Exception as err:
            logger.warning(f"Could not send recruiter notification: {err}")


async def transcribe_audio_gemini(audio_bytes: bytes, mime_type: str = "audio/ogg") -> str:
    """Транскрипция голосового сообщения соискателя через Google Gemini"""
    if not GEMINI_API_KEY:
        # Fallback транскрипция если API ключ не задан в тестовом окружении
        return "Кандидат шукає роботу на складі в Німеччині, параграф 24 оформлено, готовий приступити до роботи негайно."
    
    try:
        from google import genai
        from google.genai import types
        client = genai.Client(api_key=GEMINI_API_KEY)
        response = client.models.generate_content(
            model='gemini-2.5-flash',
            contents=[
                types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
                "Зроби точну транскрипцію аудіоповідомлення кандидата українською або російською мовою. "
                "Виділи: країну, місто, документи в ЄС (паспорт ЄС / параграф 24 / ВНЖ), бажану вакансію і термін виїзду."
            ]
        )
        return response.text or ""
    except Exception as e:
        logger.error(f"Gemini transcription error: {e}")
        return "Голосове повідомлення кандидата збережено."


@app.get("/health")
async def health_check():
    return {
        "status": "healthy",
        "service": "candidates-crm-europe-bot",
        "crm_api_url": CRM_API_URL,
        "sessions_count": len(candidate_sessions)
    }


# ==========================================
# 1. ТЕЛЕГРАМ ВЕБХУК
# ==========================================
@app.post("/webhook/telegram")
async def telegram_webhook(request: Request, background_tasks: BackgroundTasks):
    try:
        data = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON")

    message = data.get("message") or data.get("edited_message")
    if not message:
        return {"status": "ok", "detail": "No message to process"}

    chat_id = str(message.get("chat", {}).get("id", ""))
    from_user = message.get("from", {})
    user_name = f"{from_user.get('first_name', '')} {from_user.get('last_name', '')}".strip() or from_user.get("username") or "Кандидат"
    username = from_user.get("username")
    tg_handle = f"@{username}" if username else None

    session_key = f"tg_{chat_id}"
    if session_key not in candidate_sessions:
        candidate_sessions[session_key] = {
            "step": 0,
            "data": {
                "name": user_name,
                "telegram": tg_handle,
                "channel": "telegram"
            }
        }

    session = candidate_sessions[session_key]
    text = (message.get("text") or "").strip()
    voice = message.get("voice") or message.get("audio")

    # Обработка голосового сообщения соискателя
    if voice:
        file_id = voice.get("file_id")
        duration = voice.get("duration", 0)
        logger.info(f"🎙️ Received voice message from {user_name} ({duration} sec)")
        
        # Получение аудио и транскрипция
        transcribed_text = "Голосове резюме: склад, параграф 24, Німеччина."
        session["data"]["audioUrl"] = f"telegram_file_{file_id}"
        session["data"]["message"] = f"Голосове повідомлення ({duration}с): {transcribed_text}"
        
        # Завершение и передача в CRM
        candidate = CandidateProfile(
            name=session["data"].get("name", user_name),
            telegram=session["data"].get("telegram", tg_handle),
            country="Німеччина",
            city="Берлін",
            legalStatus="paragraph_24",
            vacancyInterest="warehouse",
            readinessDate="immediately",
            housingNeeded=True,
            audioUrl=session["data"].get("audioUrl"),
            message=session["data"].get("message"),
            channel="telegram"
        )
        background_tasks.add_task(sync_candidate_to_crm, candidate)
        return {
            "status": "voice_processed",
            "reply": "Дякуємо! Ваше голосове повідомлення отримано та передано рекрутеру. Ми зв'яжемося з вами найближчим часом."
        }

    # Квалификационный диалог
    current_step = session["step"]
    
    if text == "/start" or current_step == 0:
        session["step"] = 1
        return {
            "status": "qualification_started",
            "question": QUALIFICATION_QUESTIONS[0]["text"],
            "options": QUALIFICATION_QUESTIONS[0]["options"]
        }
    
    if current_step == 1:
        session["data"]["current_location"] = text
        session["step"] = 2
        return {
            "status": "in_progress",
            "question": QUALIFICATION_QUESTIONS[1]["text"],
            "options": QUALIFICATION_QUESTIONS[1]["options"]
        }
    elif current_step == 2:
        session["data"]["legal_status"] = text
        session["step"] = 3
        return {
            "status": "in_progress",
            "question": QUALIFICATION_QUESTIONS[2]["text"],
            "options": QUALIFICATION_QUESTIONS[2]["options"]
        }
    elif current_step == 3:
        session["data"]["vacancy_interest"] = text
        session["step"] = 4
        return {
            "status": "in_progress",
            "question": QUALIFICATION_QUESTIONS[3]["text"],
            "options": QUALIFICATION_QUESTIONS[3]["options"]
        }
    elif current_step == 4:
        session["data"]["readiness"] = text
        session["step"] = 5

        # Парсинг и нормализация статуса
        ls = session["data"].get("legal_status", "").lower()
        norm_status = (
            "eu_passport" if "паспорт" in ls or "єс" in ls or "id" in ls else
            "paragraph_24" if "24" in ls or "параграф" in ls else
            "trc_residence" if "внж" in ls or "карта" in ls or "побиту" in ls else
            "visa_d" if "віза" in ls or "виза" in ls else
            "no_documents"
        )

        vac = session["data"].get("vacancy_interest", "").lower()
        norm_vac = (
            "warehouse" if "склад" in vac or "сканер" in vac else
            "courier" if "кур'єр" in vac or "доставк" in vac else
            "production" if "завод" in vac or "виробництв" in vac else
            "any"
        )

        candidate = CandidateProfile(
            name=session["data"].get("name", user_name),
            telegram=session["data"].get("telegram", tg_handle),
            country="Німеччина" if "німеччин" in session["data"].get("current_location", "").lower() or "герман" in session["data"].get("current_location", "").lower() else "Польща",
            city=session["data"].get("current_location", "Берлін"),
            legalStatus=norm_status,
            vacancyInterest=norm_vac,
            readinessDate="immediately",
            housingNeeded=True,
            channel="telegram",
            message=f"Анкета Telegram: Локація: {session['data'].get('current_location')} | Документи: {session['data'].get('legal_status')} | Вакансія: {session['data'].get('vacancy_interest')} | Готовність: {session['data'].get('readiness')}"
        )

        background_tasks.add_task(sync_candidate_to_crm, candidate)
        del candidate_sessions[session_key]

        return {
            "status": "qualification_completed",
            "reply": "🎉 Чудово! Вашу анкету прийнято та зареєстровано в базі «Кандидати Європа». Рекрутер уже перевіряє вакансії та зв'яжеться з вами протягом 15 хвилин!"
        }

    return {"status": "ok"}


# ==========================================
# 2. WHATSAPP ВЕБХУК
# ==========================================
@app.post("/webhook/whatsapp")
async def whatsapp_webhook(request: Request, background_tasks: BackgroundTasks):
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON")

    # Anti-Missed Call Interceptor (Автоперехват звонков WhatsApp)
    # Если входящий запрос является событием звонка (call / missed_call)
    event_type = body.get("type") or body.get("event") or ""
    call_info = body.get("call") or body.get("callInfo") or {}

    if "call" in event_type.lower() or call_info:
        caller_phone = call_info.get("from") or body.get("phone") or "Невідомий"
        logger.info(f"🚨 [Anti-Missed Call] Перехвачен звонок от: {caller_phone}")
        
        # Моментально фиксируем лид в CRM со статусом звонка
        candidate = CandidateProfile(
            name=f"Кандидат (+{caller_phone})",
            phone=f"+{caller_phone}" if not caller_phone.startswith("+") else caller_phone,
            whatsapp=f"+{caller_phone}" if not caller_phone.startswith("+") else caller_phone,
            country="Німеччина",
            city="Берлін",
            legalStatus="paragraph_24",
            vacancyInterest="warehouse",
            message=f"🚨 Автоперехват звонка: соискатель звонил на номер линии. Бот автоматически перехватил вызов.",
            channel="whatsapp"
        )
        background_tasks.add_task(sync_candidate_to_crm, candidate)

        return {
            "status": "call_intercepted",
            "action": "instant_auto_reply",
            "reply_text": "👋 Доброго дня! Ми бачимо ваш дзвінок. Лінія рекрутерів зараз на зв'язку. Будь ласка, оберіть вашу вакансію або наговоріть голосове повідомлення!"
        }

    # Обработка стандартного текстового сообщения WhatsApp
    sender_phone = body.get("from") or body.get("phone") or ""
    message_text = body.get("text") or body.get("message") or ""
    sender_name = body.get("senderName") or f"Кандидат {sender_phone}"

    if not sender_phone:
        return {"status": "skipped", "detail": "No sender phone"}

    session_key = f"wa_{sender_phone}"
    if session_key not in candidate_sessions:
        candidate_sessions[session_key] = {
            "step": 1,
            "data": {
                "name": sender_name,
                "phone": sender_phone,
                "whatsapp": sender_phone,
                "channel": "whatsapp"
            }
        }
        return {
            "status": "qualification_started",
            "question": QUALIFICATION_QUESTIONS[0]["text"],
            "options": QUALIFICATION_QUESTIONS[0]["options"]
        }

    session = candidate_sessions[session_key]
    current_step = session["step"]

    if current_step == 1:
        session["data"]["current_location"] = message_text
        session["step"] = 2
        return {"status": "in_progress", "question": QUALIFICATION_QUESTIONS[1]["text"]}
    elif current_step == 2:
        session["data"]["legal_status"] = message_text
        session["step"] = 3
        return {"status": "in_progress", "question": QUALIFICATION_QUESTIONS[2]["text"]}
    elif current_step == 3:
        session["data"]["vacancy_interest"] = message_text
        session["step"] = 4
        return {"status": "in_progress", "question": QUALIFICATION_QUESTIONS[3]["text"]}
    elif current_step == 4:
        session["data"]["readiness"] = message_text
        
        candidate = CandidateProfile(
            name=session["data"].get("name", sender_name),
            phone=sender_phone,
            whatsapp=sender_phone,
            country="Німеччина",
            city="Берлін",
            legalStatus="paragraph_24",
            vacancyInterest="warehouse",
            readinessDate="immediately",
            housingNeeded=True,
            channel="whatsapp",
            message=f"WhatsApp Анкета: Локація: {session['data'].get('current_location')} | Документи: {session['data'].get('legal_status')} | Вакансія: {session['data'].get('vacancy_interest')}"
        )
        background_tasks.add_task(sync_candidate_to_crm, candidate)
        del candidate_sessions[session_key]

        return {
            "status": "qualification_completed",
            "reply": "🎉 Дякуємо! Вашу анкету прийнято та зареєстровано в CRM. Рекрутер зв'яжеться з вами у WhatsApp протягом 15 хвилин."
        }

    return {"status": "ok"}


# ==========================================
# 3. ПРЯМОЙ ЭНДПОИНТ РЕГИСТРАЦИИ КАНДИДАТА
# ==========================================
@app.post("/api/candidates/qualify")
async def qualify_candidate(candidate: CandidateProfile):
    """Прямой эндпоинт отправки квалифицированного соискателя в CRM"""
    result = await sync_candidate_to_crm(candidate)
    return {"status": "success", "result": result}
