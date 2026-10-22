import pytest
import asyncio
from httpx import AsyncClient, ASGITransport
from main import app, candidate_sessions

@pytest.mark.asyncio
async def test_health_check():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        response = await ac.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert data["service"] == "candidates-crm-europe-bot"

@pytest.mark.asyncio
async def test_telegram_qualification_flow():
    candidate_sessions.clear()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        # Step 0: /start
        resp1 = await ac.post("/webhook/telegram", json={
            "message": {
                "chat": {"id": 123456789},
                "from": {"first_name": "Іван", "last_name": "Франко", "username": "ivan_franko"},
                "text": "/start"
            }
        })
        assert resp1.status_code == 200
        data1 = resp1.json()
        assert data1["status"] == "qualification_started"
        assert "1️⃣" in data1["question"]

        # Step 1: Location
        resp2 = await ac.post("/webhook/telegram", json={
            "message": {
                "chat": {"id": 123456789},
                "from": {"first_name": "Іван", "last_name": "Франко", "username": "ivan_franko"},
                "text": "Німеччина, Мюнхен"
            }
        })
        assert resp2.status_code == 200
        data2 = resp2.json()
        assert data2["status"] == "in_progress"
        assert "2️⃣" in data2["question"]

        # Step 2: Documents
        resp3 = await ac.post("/webhook/telegram", json={
            "message": {
                "chat": {"id": 123456789},
                "from": {"first_name": "Іван", "last_name": "Франко", "username": "ivan_franko"},
                "text": "Параграф 24"
            }
        })
        assert resp3.status_code == 200
        data3 = resp3.json()
        assert data3["status"] == "in_progress"
        assert "3️⃣" in data3["question"]

        # Step 3: Vacancy
        resp4 = await ac.post("/webhook/telegram", json={
            "message": {
                "chat": {"id": 123456789},
                "from": {"first_name": "Іван", "last_name": "Франко", "username": "ivan_franko"},
                "text": "Склад (комплектація зі сканером)"
            }
        })
        assert resp4.status_code == 200
        data4 = resp4.json()
        assert data4["status"] == "in_progress"
        assert "4️⃣" in data4["question"]

        # Step 4: Readiness & Housing
        resp5 = await ac.post("/webhook/telegram", json={
            "message": {
                "chat": {"id": 123456789},
                "from": {"first_name": "Іван", "last_name": "Франко", "username": "ivan_franko"},
                "text": "Негайно, потрібне житло від складу"
            }
        })
        assert resp5.status_code == 200
        data5 = resp5.json()
        assert data5["status"] == "qualification_completed"
        assert "прийнято" in data5["reply"]

@pytest.mark.asyncio
async def test_anti_missed_call_interceptor():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        resp = await ac.post("/webhook/whatsapp", json={
            "event": "incoming_call",
            "type": "call",
            "call": {
                "from": "4917612345678",
                "status": "ringing"
            }
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "call_intercepted"
        assert data["action"] == "instant_auto_reply"
        assert "бачимо ваш дзвінок" in data["reply_text"]

@pytest.mark.asyncio
async def test_telegram_voice_message_interception():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        resp = await ac.post("/webhook/telegram", json={
            "message": {
                "chat": {"id": 987654321},
                "from": {"first_name": "Тарас", "username": "taras_shevchenko"},
                "voice": {
                    "file_id": "voice_file_abc123",
                    "duration": 18
                }
            }
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "voice_processed"
        assert "голосове повідомлення отримано" in data["reply"]

@pytest.mark.asyncio
async def test_direct_candidate_qualify_api():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        resp = await ac.post("/api/candidates/qualify", json={
            "name": "Максим Бондаренко",
            "phone": "+4916098765432",
            "whatsapp": "+4916098765432",
            "telegram": "@maks_bond",
            "country": "Німеччина",
            "city": "Дюссельдорф",
            "legalStatus": "eu_passport",
            "vacancyInterest": "warehouse",
            "readinessDate": "immediately",
            "housingNeeded": False,
            "hasCar": True,
            "channel": "telegram"
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "success"
        assert data["result"]["status"] == "success"
