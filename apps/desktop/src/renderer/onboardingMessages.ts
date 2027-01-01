import { useCallback } from 'react';
import { useLanguage, type Language } from './i18n.js';
import { isShipped, packOf, type ShippedLanguage } from '../languages.js';

type Localized = Record<ShippedLanguage, string>;
const text = (en: string, es: string, fr: string, de: string, pt: string, ja: string, zh: string): Localized => ({ en, es, fr, de, pt, ja, zh });

export const onboardingMessages = {
  'step.welcome': text('Hello', 'Hola', 'Bonjour', 'Hallo', 'Olá', 'はじめに', '你好'),
  'step.providers': text('Models', 'Modelos', 'Modèles', 'Modelle', 'Modelos', 'モデル', '模型'),
  'step.models': text('Models', 'Modelos', 'Modèles', 'Modelle', 'Modelos', 'モデル', '模型'),
  'step.cloud': text('Cloud models', 'Modelos en la nube', 'Modèles cloud', 'Cloud-Modelle', 'Modelos na nuvem', 'クラウドモデル', '云端模型'),
  'step.setup': text('Setting up', 'Preparando', 'Installation', 'Einrichtung', 'Preparando', 'セットアップ中', '正在设置'),
  'step.import': text('Your old chats', 'Tus chats anteriores', 'Vos anciennes conversations', 'Deine alten Chats', 'Suas conversas antigas', 'これまでのチャット', '你的旧聊天'),
  importChats: text('Want your old chats here too?', '¿Quieres traer también tus chats anteriores?', 'Voulez-vous aussi vos anciennes conversations ici ?', 'Möchtest du auch deine alten Chats hier haben?', 'Quer trazer suas conversas antigas também?', 'これまでのチャットもここに持ってきますか？', '想把旧聊天也带过来吗？'),
  importChatsLead: text(
    'Pick a data export from Grok, ChatGPT or Claude. Its chats come in as read-only history.',
    'Elige una exportación de datos de Grok, ChatGPT o Claude. Sus chats llegan como historial de solo lectura.',
    'Choisissez un export de données de Grok, ChatGPT ou Claude. Ses conversations arrivent en historique en lecture seule.',
    'Wähle einen Datenexport von Grok, ChatGPT oder Claude. Seine Chats kommen als schreibgeschützter Verlauf.',
    'Escolha uma exportação de dados do Grok, ChatGPT ou Claude. As conversas chegam como histórico somente leitura.',
    'Grok、ChatGPT、Claude のデータエクスポートを選んでください。チャットは読み取り専用の履歴として取り込まれます。',
    '选择 Grok、ChatGPT 或 Claude 的数据导出。其中的聊天会作为只读历史导入。',
  ),
  setup: text('Nekko Agent setup', 'Configuración de Nekko Agent', 'Configuration de Nekko Agent', 'Nekko Agent einrichten', 'Configuração do Nekko Agent', 'Nekko Agent のセットアップ', 'Nekko Agent 设置'),
  progress: text('Setup progress', 'Progreso de la configuración', 'Progression de la configuration', 'Einrichtungsfortschritt', 'Progresso da configuração', 'セットアップの進行状況', '设置进度'),
  stepCount: text('Step {index} of {total}: {title}', 'Paso {index} de {total}: {title}', 'Étape {index} sur {total} : {title}', 'Schritt {index} von {total}: {title}', 'Etapa {index} de {total}: {title}', '{total} ステップ中 {index}：{title}', '第 {index} 步，共 {total} 步：{title}'),
  skipStep: text('Skip step', 'Omitir paso', 'Ignorer cette étape', 'Schritt überspringen', 'Pular etapa', 'この手順をスキップ', '跳过此步'),
  saveFailed: text(
    'Nekko couldn’t save your setup. Try again.',
    'Nekko no pudo guardar tu configuración. Inténtalo de nuevo.',
    'Nekko n’a pas pu enregistrer votre configuration. Réessayez.',
    'Nekko konnte deine Einrichtung nicht speichern. Versuch es noch einmal.',
    'O Nekko não conseguiu salvar sua configuração. Tente de novo.',
    'セットアップを保存できませんでした。もう一度お試しください。',
    'Nekko 无法保存你的设置。请重试。',
  ),
  back: text('Back', 'Atrás', 'Retour', 'Zurück', 'Voltar', '戻る', '返回'),
  next: text('Next', 'Siguiente', 'Suivant', 'Weiter', 'Avançar', '次へ', '下一步'),
  start: text('Let’s go', 'Vamos', 'C’est parti', 'Los geht’s', 'Vamos lá', 'はじめる', '开始'),
  hi: text('Hi!', '¡Hola!', 'Salut !', 'Hallo!', 'Olá!', 'こんにちは！', '你好！'),
  welcome: text('Hi, I’m Nekko.', 'Hola, soy Nekko.', 'Bonjour, je suis Nekko.', 'Hallo, ich bin Nekko.', 'Olá, eu sou o Nekko.', 'こんにちは、Nekko です。', '你好，我是 Nekko。'),
  welcomeBody: text('I’m the agent that lives on your computer. Give me about a minute and I’ll get myself ready for you.', 'Soy el agente que vive en tu computadora. Dame un minuto y me preparo para ti.', 'Je suis l’agent qui vit sur votre ordinateur. Donnez-moi environ une minute et je me prépare pour vous.', 'Ich bin der Agent auf deinem Computer. Gib mir etwa eine Minute, dann mache ich mich für dich bereit.', 'Sou o agente que vive no seu computador. Me dê cerca de um minuto e eu me preparo para você.', 'あなたのコンピューターで動くエージェントです。1分ほどで準備を整えます。', '我是运行在你电脑上的智能体。给我大约一分钟，我就为你准备好。'),
  name: text('What should I call you?', '¿Cómo quieres que te llame?', 'Comment dois-je vous appeler ?', 'Wie soll ich dich nennen?', 'Como devo chamar você?', 'お名前を教えてください', '我该怎么称呼你？'),
  namePlaceholder: text('Your name (optional)', 'Tu nombre (opcional)', 'Votre prénom (facultatif)', 'Dein Name (optional)', 'Seu nome (opcional)', 'お名前（任意）', '你的名字（可选）'),
  email: text("What's your email?", '¿Cuál es tu correo electrónico?', 'Quelle est votre adresse e-mail ?', 'Wie lautet deine E-Mail-Adresse?', 'Qual é o seu e-mail?', 'メールアドレスを教えてください', '你的电子邮件地址是什么？'),
  privacy: text('Privacy policy', 'Política de privacidad', 'politique de confidentialité', 'Datenschutzerklärung', 'Política de privacidade', 'プライバシーポリシー', '隐私政策'),
  emailSavedLocally: text("Saved your email here, but it didn't reach Nekko Cloud: {error}", 'Guardamos tu correo aquí, pero no llegó a Nekko Cloud: {error}', 'Votre adresse a été enregistrée ici, mais Nekko Cloud ne l’a pas reçue : {error}', 'Deine E-Mail-Adresse wurde hier gespeichert, hat Nekko Cloud aber nicht erreicht: {error}', 'Seu e-mail foi salvo aqui, mas não chegou ao Nekko Cloud: {error}', 'メールアドレスはこの端末に保存されましたが、Nekko Cloud に届きませんでした：{error}', '电子邮件地址已保存在此设备，但未能发送到 Nekko Cloud：{error}'),
  look: text('Make it yours', 'Dale tu estilo', 'À votre image', 'Mach es zu deinem', 'Deixe do seu jeito', '好みの外観に', '自定义外观'),
  providers: text('Connect a model', 'Conecta un modelo', 'Connecter un modèle', 'Ein Modell verbinden', 'Conecte um modelo', 'モデルを接続', '连接模型'),
  tracking: text('Track the work', 'Haz seguimiento del trabajo', 'Suivre le travail', 'Arbeit verfolgen', 'Acompanhe o trabalho', '作業を追跡する', '跟踪工作'),
  help: text('Help improve Nekko Agent?', '¿Quieres ayudar a mejorar Nekko Agent?', 'Envie d’aider à améliorer Nekko Agent ?', 'Nekko Agent verbessern helfen?', 'Quer ajudar a melhorar o Nekko Agent?', 'Nekko Agent の改善に協力しますか？', '愿意帮助改进 Nekko Agent 吗？'),
  'step.you': text('You', 'Tú', 'Vous', 'Du', 'Você', 'あなた', '你'),
  'step.look': text('Make it yours', 'Dale tu estilo', 'À votre image', 'Mach es zu deinem', 'Deixe do seu jeito', '好みに合わせる', '个性化'),
  termsLead: text('By clicking “Let’s go” you agree to the ', 'Al hacer clic en «Vamos» aceptas los ', 'En cliquant sur « C’est parti », vous acceptez les ', 'Mit einem Klick auf „Los geht’s“ stimmst du den ', 'Ao clicar em “Vamos lá”, você concorda com os ', '「はじめる」をクリックすると、', '点击“开始”即表示你同意'),
  termsOfService: text('Terms of service', 'Términos del servicio', 'conditions d’utilisation', 'Nutzungsbedingungen', 'Termos de serviço', '利用規約', '服务条款'),
  termsAnd: text(' and ', ' y la ', ' et la ', ' und der ', ' e a ', ' と', '和'),
  termsEnd: text('.', '.', '.', ' zu.', '.', 'に同意したことになります。', '。'),
  updatesTitle: text('Be first to use major updates and exclusive discounts.', 'Sé el primero en usar las grandes novedades y los descuentos exclusivos.', 'Soyez le premier à profiter des grandes nouveautés et des offres exclusives.', 'Sei der Erste bei großen Updates und exklusiven Rabatten.', 'Seja o primeiro a usar as grandes novidades e os descontos exclusivos.', '大きなアップデートや限定割引をいち早くお届けします。', '第一时间体验重大更新和专属优惠。'),
  updatesSub: text('Leave your email and I’ll tell you when something big lands.', 'Deja tu correo y te aviso cuando llegue algo grande.', 'Laissez votre adresse e-mail et je vous préviens quand quelque chose d’important arrive.', 'Hinterlasse deine E-Mail-Adresse, dann sage ich dir Bescheid, wenn etwas Großes kommt.', 'Deixe seu e-mail e eu aviso quando algo grande chegar.', 'メールアドレスを教えてください。大きな更新があればお知らせします。', '留下你的邮箱，有重大更新时我会通知你。'),
  keepPosted: text('Keep me posted', 'Mantenme al tanto', 'Me tenir informé', 'Auf dem Laufenden halten', 'Me mantenha informado', 'お知らせを受け取る', '通知我'),
  updatesPromise: text('We never sell or share your email, and we try our best never to spam. We aim for no more than once a week.', 'Nunca vendemos ni compartimos tu correo y hacemos todo lo posible por no enviar spam. Intentamos no escribirte más de una vez por semana.', 'Nous ne vendons ni ne partageons jamais votre adresse et faisons de notre mieux pour ne pas vous spammer. Nous visons un e-mail par semaine au maximum.', 'Wir verkaufen oder teilen deine E-Mail-Adresse nie und geben uns Mühe, keinen Spam zu schicken. Wir wollen höchstens einmal pro Woche schreiben.', 'Nunca vendemos nem compartilhamos seu e-mail e fazemos o possível para não enviar spam. Nossa meta é no máximo uma vez por semana.', 'メールアドレスを販売・共有することはなく、迷惑メールにならないよう心がけます。配信は週1回までを目安にしています。', '我们绝不会出售或共享你的邮箱，也会尽力避免打扰你。我们的目标是每周最多一封。'),
  checkInbox: text('Check your inbox.', 'Revisa tu bandeja de entrada.', 'Consultez votre boîte de réception.', 'Sieh in deinem Posteingang nach.', 'Confira sua caixa de entrada.', '受信トレイをご確認ください。', '请查看你的收件箱。'),
  checkInboxBody: text('One email to confirm {email}, then you’re on the list.', 'Un correo para confirmar {email} y ya estás en la lista.', 'Un e-mail pour confirmer {email}, et vous êtes inscrit.', 'Eine E-Mail zur Bestätigung von {email}, dann bist du auf der Liste.', 'Um e-mail para confirmar {email} e você já está na lista.', '{email} 宛てに確認メールを1通お送りします。確認が済めば登録完了です。', '我们会向 {email} 发送一封确认邮件，确认后你就在名单里了。'),
  cloudWhat: text('What’s Nekko Cloud?', '¿Qué es Nekko Cloud?', 'Qu’est-ce que Nekko Cloud ?', 'Was ist Nekko Cloud?', 'O que é o Nekko Cloud?', 'Nekko Cloud とは？', '什么是 Nekko Cloud？'),
  cloudLead: text('Every model and agent stays free without an account. Nekko Cloud adds:', 'Todos los modelos y agentes siguen siendo gratis sin cuenta. Nekko Cloud añade:', 'Tous les modèles et agents restent gratuits sans compte. Nekko Cloud ajoute :', 'Alle Modelle und Agenten bleiben ohne Konto kostenlos. Nekko Cloud bietet zusätzlich:', 'Todos os modelos e agentes continuam gratuitos sem conta. O Nekko Cloud acrescenta:', 'アカウントがなくても、すべてのモデルとエージェントは無料のままです。Nekko Cloud では次のことができます。', '没有账户时，所有模型和智能体依然免费。Nekko Cloud 还提供：'),
  createAccount: text('Create an account', 'Crear una cuenta', 'Créer un compte', 'Konto erstellen', 'Criar uma conta', 'アカウントを作成', '创建账户'),
  seePlans: text('See plans', 'Ver planes', 'Voir les offres', 'Tarife ansehen', 'Ver planos', 'プランを見る', '查看套餐'),
  ownServer: text('Use my own server', 'Usar mi propio servidor', 'Utiliser mon propre serveur', 'Eigenen Server nutzen', 'Usar meu próprio servidor', '自分のサーバーを使う', '使用我自己的服务器'),
  haveAccount: text('Have an account?', '¿Ya tienes cuenta?', 'Déjà un compte ?', 'Schon ein Konto?', 'Já tem conta?', 'アカウントをお持ちですか？', '已有账户？'),
  signIn: text('Sign in', 'Inicia sesión', 'Se connecter', 'Anmelden', 'Entrar', 'サインイン', '登录'),
  close: text('Close', 'Cerrar', 'Fermer', 'Schließen', 'Fechar', '閉じる', '关闭'),
  extraWeek: text('Get an extra week of Nekko Cloud free', 'Consigue una semana extra de Nekko Cloud gratis', 'Obtenez une semaine de Nekko Cloud en plus, gratuitement', 'Eine zusätzliche Woche Nekko Cloud gratis', 'Ganhe uma semana extra de Nekko Cloud grátis', 'Nekko Cloud をさらに1週間無料で', '额外免费获得一周 Nekko Cloud'),
  weekTitle: text('An extra week of Nekko Cloud, on me.', 'Una semana extra de Nekko Cloud, cortesía de la casa.', 'Une semaine de Nekko Cloud en plus, c’est moi qui offre.', 'Eine zusätzliche Woche Nekko Cloud, auf meine Kosten.', 'Uma semana extra de Nekko Cloud, por minha conta.', 'Nekko Cloud をさらに1週間、プレゼントします。', '额外一周 Nekko Cloud，我请客。'),
  weekBody: text('Create your account now, during setup, and your free trial runs an extra 7 days. You can cancel any time before it ends.', 'Crea tu cuenta ahora, durante la configuración, y tu prueba gratuita dura 7 días más. Puedes cancelar en cualquier momento antes de que termine.', 'Créez votre compte maintenant, pendant la configuration, et votre essai gratuit dure 7 jours de plus. Vous pouvez annuler à tout moment avant la fin.', 'Erstelle dein Konto jetzt, während der Einrichtung, und deine kostenlose Testphase verlängert sich um 7 Tage. Du kannst jederzeit vor Ablauf kündigen.', 'Crie sua conta agora, durante a configuração, e seu teste gratuito dura 7 dias a mais. Você pode cancelar a qualquer momento antes do fim.', 'セットアップ中にアカウントを作成すると、無料トライアルが7日間延びます。終了前ならいつでもキャンセルできます。', '现在在设置过程中创建账户，免费试用将延长 7 天。试用结束前可随时取消。'),
  weekNo: text('No thanks, stay free', 'No, gracias, sigo gratis', 'Non merci, je reste en gratuit', 'Nein danke, ich bleibe kostenlos', 'Não, obrigado, vou ficar no gratuito', 'いいえ、無料のままにします', '不用了，继续免费使用'),
  gettingAnswers: text('Getting your settings…', 'Recuperando tus ajustes…', 'Récupération de vos réglages…', 'Deine Einstellungen werden geholt …', 'Buscando suas configurações…', '設定を取得しています…', '正在获取你的设置…'),
  welcomeBack: text('Welcome back!', '¡Hola de nuevo!', 'Bon retour !', 'Willkommen zurück!', 'Olá de novo!', 'おかえりなさい！', '欢迎回来！'),
  welcomeBackName: text('Welcome back, {name}!', '¡Hola de nuevo, {name}!', 'Bon retour, {name} !', 'Willkommen zurück, {name}!', 'Olá de novo, {name}!', '{name}さん、おかえりなさい！', '欢迎回来，{name}！'),
  welcomeBackSub: text('Your settings came with your account, so I skipped the questions. Let’s just set up models on this computer.', 'Tus ajustes vinieron con tu cuenta, así que me salté las preguntas. Solo falta configurar los modelos en este equipo.', 'Vos réglages sont arrivés avec votre compte, j’ai donc sauté les questions. Il ne reste qu’à configurer les modèles sur cet ordinateur.', 'Deine Einstellungen kamen mit deinem Konto, also habe ich die Fragen übersprungen. Jetzt richten wir nur noch Modelle auf diesem Computer ein.', 'Suas configurações vieram com a sua conta, então pulei as perguntas. Só falta configurar os modelos neste computador.', '設定はアカウントから引き継いだので、質問は省きました。あとはこのコンピューターでモデルを設定するだけです。', '你的设置已随账户同步过来，所以我跳过了提问。接下来只需在这台电脑上设置模型。'),
  restoredYou: text('Your name and preferences', 'Tu nombre y preferencias', 'Votre prénom et vos préférences', 'Dein Name und deine Vorlieben', 'Seu nome e preferências', 'お名前と好み', '你的名字和偏好'),
  setUpComputer: text('Set up this computer', 'Configurar este equipo', 'Configurer cet ordinateur', 'Diesen Computer einrichten', 'Configurar este computador', 'このコンピューターを設定', '设置这台电脑'),
  usesLead: text('Let me know all the things we’ll be working on together?', 'Cuéntame todo en lo que vamos a trabajar juntos.', 'Dites-moi tout ce sur quoi nous allons travailler ensemble.', 'Sag mir, woran wir alles zusammen arbeiten werden.', 'Conte-me tudo em que vamos trabalhar juntos.', '一緒に取り組むことを、すべて教えてください。', '请告诉我，我们要一起做的所有事情。'),
  'use.code': text('Software', 'Software', 'Logiciel', 'Software', 'Software', 'ソフトウェア', '软件'),
  'use.design': text('Design', 'Diseño', 'Design', 'Design', 'Design', 'デザイン', '设计'),
  'use.writing': text('Writing', 'Escritura', 'Écriture', 'Schreiben', 'Escrita', '執筆', '写作'),
  'use.research': text('Research', 'Investigación', 'Recherche', 'Recherche', 'Pesquisa', '調査', '研究'),
  'use.work': text('Work and docs', 'Trabajo y documentos', 'Travail et documents', 'Arbeit und Dokumente', 'Trabalho e documentos', '仕事とドキュメント', '工作与文档'),
  'use.learn': text('Learning', 'Aprendizaje', 'Apprentissage', 'Lernen', 'Aprendizado', '学習', '学习'),
  'use.fun': text('Just for fun', 'Solo por diversión', 'Pour le plaisir', 'Nur zum Spaß', 'Só por diversão', '楽しみのため', '纯粹好玩'),
  'use.explore': text('Exploring', 'Explorando', 'Exploration', 'Entdecken', 'Explorando', '試してみる', '随便看看'),
  firstTime: text('Familiar with AI?', '¿Conoces la IA?', 'Vous connaissez l’IA ?', 'Kennst du dich mit KI aus?', 'Você conhece IA?', 'AIには慣れていますか？', '你熟悉 AI 吗？'),
  letsMakeYours: text('Let’s make it yours.', 'Hagámoslo tuyo.', 'Faisons-en votre espace.', 'Machen wir es zu deinem.', 'Vamos deixar do seu jeito.', '好みに合わせましょう。', '让它成为你的。'),
  makeYoursSub: text('Change any of it later in Settings.', 'Puedes cambiarlo todo después en Ajustes.', 'Vous pourrez tout modifier plus tard dans les réglages.', 'Alles lässt sich später in den Einstellungen ändern.', 'Você pode mudar tudo depois em Configurações.', 'どれも後から設定で変更できます。', '以上内容之后都可以在“设置”中更改。'),
  netTitle: text('Connect to the internet', 'Conectarse a internet', 'Se connecter à internet', 'Mit dem Internet verbinden', 'Conectar à internet', 'インターネットに接続', '连接互联网'),
  netBody: text('Cloud models, updates, and web search for your agents.', 'Modelos en la nube, actualizaciones y búsqueda web para tus agentes.', 'Modèles cloud, mises à jour et recherche web pour vos agents.', 'Cloud-Modelle, Updates und Websuche für deine Agenten.', 'Modelos na nuvem, atualizações e busca na web para seus agentes.', 'クラウドモデル、アップデート、エージェントのウェブ検索に使います。', '为你的智能体提供云端模型、更新和网页搜索。'),
  netOff: text('Your agents can’t connect to the internet while this is off.', 'Tus agentes no pueden conectarse a internet mientras esto esté desactivado.', 'Vos agents ne peuvent pas se connecter à internet tant que ceci est désactivé.', 'Deine Agenten können sich nicht mit dem Internet verbinden, solange dies aus ist.', 'Seus agentes não podem se conectar à internet enquanto isso estiver desativado.', 'これをオフにしている間、エージェントはインターネットに接続できません。', '关闭后，你的智能体将无法连接互联网。'),
  netOffDetail: text('New chats start in Local only mode: models on this computer, no web search and no cloud models. You can change a chat’s mode at any time. Nekko still checks for updates; that has its own switch in Settings.', 'Los chats nuevos empiezan en el modo Solo local: modelos de este equipo, sin búsqueda web ni modelos en la nube. Puedes cambiar el modo de un chat cuando quieras. Nekko sigue buscando actualizaciones; eso tiene su propio interruptor en Ajustes.', 'Les nouvelles conversations démarrent en mode Local uniquement : modèles de cet ordinateur, sans recherche web ni modèles cloud. Vous pouvez changer le mode d’une conversation à tout moment. Nekko continue de chercher des mises à jour ; cela a son propre réglage.', 'Neue Chats starten im Modus „Nur lokal“: Modelle auf diesem Computer, keine Websuche und keine Cloud-Modelle. Du kannst den Modus eines Chats jederzeit ändern. Nekko sucht weiterhin nach Updates; dafür gibt es einen eigenen Schalter in den Einstellungen.', 'Novas conversas começam no modo Somente local: modelos neste computador, sem busca na web e sem modelos na nuvem. Você pode mudar o modo de uma conversa a qualquer momento. O Nekko continua verificando atualizações; isso tem uma opção própria em Configurações.', '新しいチャットは「ローカルのみ」モードで始まります。このコンピューター上のモデルだけを使い、ウェブ検索とクラウドモデルは使いません。モードはチャットごとにいつでも変更できます。アップデートの確認は引き続き行われ、設定に専用のスイッチがあります。', '新聊天将以“仅本地”模式开始：只使用这台电脑上的模型，不进行网页搜索，也不使用云端模型。你可以随时更改某个聊天的模式。Nekko 仍会检查更新，该选项在“设置”中有单独的开关。'),
  keepOn: text('Keep it on', 'Mantenerlo activado', 'Le laisser activé', 'Eingeschaltet lassen', 'Manter ativado', 'オンのままにする', '保持开启'),
  helpTitle: text('Help out the Nekko team', 'Ayuda al equipo de Nekko', 'Aider l’équipe Nekko', 'Dem Nekko-Team helfen', 'Ajudar a equipe do Nekko', 'Nekko チームに協力する', '帮助 Nekko 团队'),
  helpBody: text('Send anonymous usage and crash reports. Never your chats or files.', 'Envía informes anónimos de uso y fallos. Nunca tus chats ni tus archivos.', 'Envoyer des rapports anonymes d’utilisation et de plantage. Jamais vos conversations ni vos fichiers.', 'Anonyme Nutzungs- und Absturzberichte senden. Nie deine Chats oder Dateien.', 'Enviar relatórios anônimos de uso e falhas. Nunca suas conversas ou arquivos.', '匿名の利用状況とクラッシュのレポートを送信します。チャットやファイルは送りません。', '发送匿名的使用情况和崩溃报告。绝不包含你的聊天或文件。'),
  doneButton: text('Done', 'Listo', 'Terminer', 'Fertig', 'Concluir', '完了', '完成'),
  firstYes: text('Yes', 'Sí', 'Oui', 'Ja', 'Sim', 'はい', '是'),
  firstNo: text('No', 'No', 'Non', 'Nein', 'Não', 'いいえ', '否'),
} as const;

export type OnboardingKey = keyof typeof onboardingMessages;
export function onboardingText(lang: Language, key: OnboardingKey, vars: Record<string, string | number> = {}) {
  const message = onboardingMessages[key];
  const text = isShipped(lang) ? message[lang] : packOf(lang)?.texts[message.en] ?? message.en;
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => String(vars[name] ?? placeholder));
}

export function useOnboardingT() {
  const lang = useLanguage();
  return useCallback((key: OnboardingKey, vars?: Record<string, string | number>) => onboardingText(lang, key, vars), [lang]);
}
