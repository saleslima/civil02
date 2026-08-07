/*
 * CONFIGURAÇÃO DO ENVIO DE E-MAIL (EmailJS)
 *
 * 1. Crie uma conta em https://www.emailjs.com/.
 * 2. Conecte o Gmail stqcopomsp@gmail.com como serviço de e-mail.
 * 3. Crie um template que utilize estas variáveis:
 *    {{to_email}}, {{to_name}}, {{password}}, {{cpf}}, {{profile}},
 *    {{shift}}, {{purpose}}, {{app_name}} e {{from_email}}.
 * 4. Preencha abaixo a chave pública, o ID do serviço e o ID do template.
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
