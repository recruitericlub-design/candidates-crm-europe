import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { Server as SocketIOServer } from 'socket.io';
import { LeadDistributionService } from '../services/lead-distribution.service';

export function createWebhookRouter(prisma: PrismaClient, distributionService: LeadDistributionService, io?: SocketIOServer) {
  const router = Router();

  // 1. Inbound Lead / Candidate Webhook (Telegram Bot / WhatsApp / Ads / API)
  router.post('/lead', async (req, res) => {
    try {
      const body = req.body || {};
      
      const name = body.name || body.fullName || body.FIO || body['Ім\'я'] || body.user_name || 'Новий кандидат';
      const rawPhone = body.phone || body.telephone || body.tel || body['Телефон'] || body.mobile || '';
      const email = body.email || body.mail || body['E-mail'] || '';
      const telegram = body.telegram || body.username || body.tg || '';
      const whatsapp = body.whatsapp || '';
      const message = body.message || body.comment || body.notes || body['Коментар'] || 'Анкета від кандидата';

      // Europe Candidate parameters
      const city = body.city || body.currentCity || '';
      const currentCountry = body.currentCountry || body.country || 'Німеччина';
      const legalStatus = body.legalStatus || body.documents || 'paragraph_24';
      const vacancyInterest = body.vacancyInterest || body.vacancy || body.profession || 'warehouse';
      const readinessDate = body.readinessDate || 'immediately';
      const housingNeeded = body.housingNeeded !== undefined ? Boolean(body.housingNeeded) : true;
      const hasCar = body.hasCar !== undefined ? Boolean(body.hasCar) : false;
      const audioUrl = body.audioUrl || body.voiceUrl || null;
      const channel = (body.channel === 'whatsapp' || body.channel === 'telegram') ? body.channel : 'ads';

      const companyName = body.company || body.organization || '';
      const utm_source = body.utm_source || body.source || (channel === 'telegram' ? 'Telegram Bot' : (channel === 'whatsapp' ? 'WhatsApp Bot' : 'Bot Recruiter'));
      const utm_campaign = body.utm_campaign || body.campaign || 'Europe Candidates 2026';

      const cleanPhone = String(rawPhone || whatsapp).replace(/\D/g, '');
      const formattedPhone = cleanPhone ? `+${cleanPhone}` : '';

      // 1. Check if Company exists (optional)
      let company = null;
      if (companyName && typeof companyName === 'string' && companyName.trim()) {
        company = await prisma.company.findFirst({
          where: { 
            name: { equals: companyName.trim(), mode: 'insensitive' as const },
            isDeleted: false 
          }
        });
      }

      // 2. Create or Find Candidate Contact
      let contact = await prisma.contact.findFirst({
        where: {
          OR: [
            ...(cleanPhone ? [{ phone: { contains: cleanPhone } }, { whatsapp: { contains: cleanPhone } }] : []),
            ...(telegram ? [{ telegram: { equals: String(telegram).trim(), mode: 'insensitive' as const } }] : []),
            ...(email ? [{ email: { equals: email.trim(), mode: 'insensitive' as const } }] : [])
          ],
          isDeleted: false
        }
      });

      if (!contact) {
        contact = await prisma.contact.create({
          data: {
            name,
            phone: formattedPhone || null,
            whatsapp: formattedPhone || (whatsapp ? String(whatsapp) : null),
            telegram: telegram ? (String(telegram).startsWith('@') ? String(telegram) : `@${telegram}`) : null,
            email: email || undefined,
            companyId: company?.id || null,
            type: 'candidate',
            currentCountry,
            country: currentCountry,
            city,
            legalStatus,
            vacancyInterest,
            readinessDate,
            housingNeeded,
            hasCar,
            audioUrl,
            profession: vacancyInterest === 'warehouse' ? 'Склад / Комплектація' : vacancyInterest === 'courier' ? 'Кур\'єр доставки' : vacancyInterest === 'production' ? 'Завод / Виробництво' : 'Різноробочий',
            status: 'Скринінг / Анкета'
          }
        });
      } else {
        // Update contact European attributes if provided
        contact = await prisma.contact.update({
          where: { id: contact.id },
          data: {
            currentCountry: currentCountry || contact.currentCountry,
            city: city || contact.city,
            legalStatus: legalStatus || contact.legalStatus,
            vacancyInterest: vacancyInterest || contact.vacancyInterest,
            readinessDate: readinessDate || contact.readinessDate,
            housingNeeded: housingNeeded !== undefined ? housingNeeded : contact.housingNeeded,
            hasCar: hasCar !== undefined ? hasCar : contact.hasCar,
            audioUrl: audioUrl || contact.audioUrl,
            telegram: telegram ? (String(telegram).startsWith('@') ? String(telegram) : `@${telegram}`) : contact.telegram
          }
        });
      }

      // 3. Process Lead Distribution into European Candidates Funnel
      const vacTitle = vacancyInterest === 'warehouse' ? 'Склад' : vacancyInterest === 'courier' ? 'Кур\'єр' : vacancyInterest === 'production' ? 'Завод' : 'Кандидат';
      const docTitle = legalStatus === 'eu_passport' ? 'Паспорт ЄС' : legalStatus === 'paragraph_24' ? '§24' : legalStatus === 'trc_residence' ? 'ВНЖ' : legalStatus === 'visa_d' ? 'Віза D' : legalStatus;
      
      const deal = await distributionService.processInboundLead({
        title: `👤 ${name} • ${currentCountry} • ${vacTitle} (${docTitle})`,
        contactId: contact.id,
        companyId: company?.id || undefined,
        channel,
        budget: 0,
        projectId: 'candidates',
        tags: ['Кандидат', utm_source, vacTitle, docTitle, currentCountry].filter(Boolean),
        customFields: JSON.stringify({
          city,
          currentCountry,
          legalStatus,
          vacancyInterest,
          readinessDate,
          housingNeeded,
          hasCar,
          audioUrl,
          message: message || '',
          source: utm_source || 'Bot Recruiter'
        })
      });

      res.status(200).json({
        status: 'success',
        message: 'Candidate lead successfully created and distributed in Europe CRM',
        dealId: deal?.id,
        contactId: contact.id
      });
    } catch (e) {
      console.error('Webhook error:', e);
      res.status(500).json({ error: 'Failed to process webhook' });
    }
  });

  // 2. Get Distribution Settings
  router.get('/distribution-settings', (req, res) => {
    res.json(distributionService.getMode());
  });

  // 3. Update Distribution Settings (Admin Toggle)
  router.post('/distribution-settings', (req, res) => {
    const { autoDistribute } = req.body;
    distributionService.setMode(!!autoDistribute);
    res.json({ success: true, autoDistribute: !!autoDistribute });
  });

  return router;
}
