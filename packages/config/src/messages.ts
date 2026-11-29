// Mensagens de WhatsApp. [seu nome] vem das Configurações do workspace. Quem envia ainda pode editar cada uma antes de abrir a conversa.
// O primeiro contato e o follow-up só oferecem o material; os links vão depois, em `material`, rastreados.
export const MESSAGES = {
  // RASCUNHO: texto final é do Gabriel
  sem_site:
    'Oi, tudo bem? Aqui é o [seu nome], faço sites para negócios locais em [cidade]. Vi a [nome do negócio] no Google e não encontrei um site. Consigo falar com o responsável ou com quem cuida do marketing? Preparei um modelo de página com os dados públicos de vocês e gravei um vídeo curto explicando. Posso enviar? Se preferir não receber mais mensagens, é só avisar.',
  // RASCUNHO: texto final é do Gabriel
  fora_do_ar:
    'Oi, tudo bem? Aqui é o [seu nome], faço sites para negócios locais em [cidade]. Tentei abrir o site da [nome do negócio] e não consegui. Consigo falar com o responsável ou com quem cuida do marketing? Preparei um modelo de página com os dados públicos de vocês e gravei um vídeo curto explicando. Posso enviar? Se preferir não receber mais mensagens, é só avisar.',
  // RASCUNHO: texto final é do Gabriel
  melhorar_site:
    'Oi, tudo bem? Aqui é o [seu nome], faço sites para negócios locais em [cidade]. Vi o site da [nome do negócio] e notei um ponto que pode melhorar: [motivo]. Consigo falar com o responsável ou com quem cuida do marketing? Preparei um modelo novo com os dados públicos de vocês e gravei um vídeo curto explicando. Posso enviar? Se preferir não receber mais mensagens, é só avisar.',
  // RASCUNHO: texto final é do Gabriel
  follow_up:
    'Oi! Aqui é o [seu nome] de novo. Ainda tenho aqui o modelo de página que preparei com os dados públicos de vocês e um vídeo curto explicando. Posso enviar para o responsável ou para quem cuida do marketing? Se preferir não receber mais mensagens, é só avisar.',
  // RASCUNHO: texto final é do Gabriel
  // Uma linha por link: sem a página ou sem o vídeo, prepareMaterial (packages/db/src/material.ts) tira a linha dele.
  material:
    'Segue o material que preparei para a [nome do negócio]:\nPágina: [link página]\nVídeo explicando: [link vídeo]\nQualquer dúvida, é só me chamar por aqui.',
  contrato: 'Segue o contrato para assinatura: [link]',
  pagamento: 'Segue o link para pagamento de [descrição], no valor de [valor], com vencimento em [data]: [link]',
};

// Palavras que sugerem pedido para parar. Comparadas sem acento e em minúsculas.
export const STOP_WORDS = [
  'parar', 'pare', 'sair', 'remover', 'não quero', 'nao quero', 'não tenho interesse', 'nao tenho interesse',
  'não mande', 'nao mande', 'descadastrar',
];
