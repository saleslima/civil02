/*
 * CONFIGURAÇÃO DO ENVIO DE E-MAIL (EmailJS)
 *
 * IMPORTANTE NO PAINEL DO EMAILJS (template_w6zv5bj):
 * - campo "To Email": {{to_email}}  (ou {{email}})
 * - assunto sugerido: {{subject}}
 * - corpo pode usar {{message}} ou as variáveis individuais
 *   {{to_name}}, {{password}}, {{cpf}}, {{profile}} e {{shift}}.
 *
 * A senha do Gmail NUNCA deve ser colocada neste arquivo.
 */
window.CIVILOFF_EMAIL_CONFIG = Object.freeze({
  provider: 'emailjs',
  endpoint: 'https://api.emailjs.com/api/v1.0/email/send',
  publicKey: 'hM3Ta4FMcKReovWuI',
  serviceId: 'service_ajr1772',
  templateId: 'template_w6zv5bj',
  senderEmail: 'stqcopomsp@gmail.com'
});
