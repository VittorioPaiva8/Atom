/**
 * Atom → e-mail de alerta pelo Gmail da Controladoria.
 *
 * Como usar (uma vez):
 *  1. script.google.com → Novo projeto → cole este código.
 *  2. Troque PARA (quem recebe) e CHAVE (uma senha longa qualquer, a mesma do secret ALERTA_EMAIL_CHAVE).
 *  3. Implantar → Nova implantação → tipo "App da Web" → Executar como: Eu → Quem pode acessar: Qualquer pessoa.
 *  4. Autorize o envio de e-mail e copie a URL do app da Web (secret ALERTA_EMAIL_URL).
 */
const PARA = "controladoria2@itax.com.br";   // pode pôr vários, separados por vírgula
const CHAVE = "TROQUE-POR-UMA-SENHA-LONGA";

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.chave !== CHAVE) return ContentService.createTextOutput("negado");
    MailApp.sendEmail({
      to: PARA,
      subject: String(d.assunto || "[Atom] alerta").slice(0, 200),
      body: String(d.texto || ""),
      htmlBody: String(d.html || d.texto || ""),
      name: "Atom",
    });
    return ContentService.createTextOutput("ok");
  } catch (err) {
    return ContentService.createTextOutput("erro: " + err);
  }
}
