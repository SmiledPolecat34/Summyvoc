export interface Section { h: string; p?: string[]; ul?: string[] }
export interface LegalDoc { slug: string; title: string; summary: string; sections: Section[] }

/**
 * Modèles de documents rédigés pour une instance privée de Summyvoc.
 * Ils décrivent fidèlement le fonctionnement du logiciel ; l'exploitant de l'instance doit les relire
 * et les adapter à sa situation (ils ne constituent pas un avis juridique).
 */
export const LEGAL: LegalDoc[] = [
  {
    slug: 'privacy',
    title: 'Politique de confidentialité',
    summary: 'Quelles données sont traitées, où elles vont, combien de temps, et comment les supprimer.',
    sections: [
      { h: 'Qui est responsable ?', p: ['Summyvoc est un outil privé. Le responsable du traitement est l’administrateur de votre instance (la personne qui vous a créé votre compte). Adressez-lui toute demande relative à vos données.'] },
      { h: 'Données traitées', ul: [
        'Compte : nom, adresse e-mail, mot de passe (conservé uniquement sous forme d’empreinte Argon2id, jamais en clair), rôle, préférences.',
        'Contenus que vous créez : transcriptions horodatées, comptes rendus, fiches, quiz, flashcards, conversations avec l’IA, dossiers, étiquettes.',
        'Audio : l’audio est un support de travail temporaire, pas un contenu conservé (voir « Durées de conservation »).',
        'Usage : nombre de requêtes à l’IA et minutes transcrites par jour, pour appliquer les limites. Aucun contenu n’est enregistré dans les journaux techniques.',
        'Intégrations : si vous connectez Notion, un jeton d’accès chiffré (AES-256) et le nom de l’espace de travail.',
      ] },
      { h: 'À qui les données sont-elles transmises ?', ul: [
        'Service d’intelligence artificielle (prestataire tiers, actuellement Groq, États-Unis) : reçoit des morceaux d’audio compressés pour la transcription, puis des extraits de texte pour générer comptes rendus, fiches, quiz et réponses du chat. Ces envois sont nécessaires au fonctionnement de ces fonctions.',
        'Hébergement : le serveur applicatif (Render) et la base de données (Neon) hébergent l’application et vos textes.',
        'Notion : uniquement si vous connectez votre compte et exportez un contenu ; le contenu exporté est alors envoyé à Notion.',
        'Aucune donnée n’est vendue ni utilisée à des fins publicitaires. Les administrateurs voient des statistiques d’usage, pas le contenu de vos enregistrements.',
      ] },
      { h: 'Durées de conservation', ul: [
        'Audio et vidéo : supprimés du serveur dès la fin du traitement. En cas d’échec, le fichier reste sur le disque temporaire du serveur jusqu’à un redémarrage ou 24 h au plus. Aucune image n’est jamais enregistrée lors d’un partage d’écran.',
        'Textes, documents, quiz, conversations : conservés jusqu’à ce que vous les supprimiez ou que votre compte soit supprimé.',
        'Sessions de connexion : 7 jours d’inactivité au maximum.',
      ] },
      { h: 'Vos droits', p: ['Vous pouvez à tout moment consulter vos données (elles sont dans l’application), les corriger (transcription et documents sont modifiables), les exporter (PDF, Word, Markdown, texte, sous-titres) et les supprimer.'], ul: [
        'Paramètres → « Supprimer toutes mes données » efface tous vos contenus en conservant le compte.',
        'Paramètres → « Supprimer mon compte » efface le compte et tout ce qu’il contient, définitivement.',
        'Pour toute autre demande (accès, opposition, limitation), contactez l’administrateur. Si vous estimez que vos droits ne sont pas respectés, vous pouvez saisir l’autorité de protection des données de votre pays (en France, la CNIL).',
      ] },
      { h: 'Sécurité', p: ['Connexion par cookie sécurisé, mots de passe hachés, jetons chiffrés, contrôle d’accès strict : chaque utilisateur n’accède qu’à ses propres données. Aucune solution n’offre un risque nul ; en cas d’incident, l’administrateur vous informera.'] },
      { h: 'Contenu des enregistrements', p: ['Les conversations enregistrées peuvent contenir des données de tiers. Vous êtes responsable d’en informer les personnes concernées (voir « Information des participants »).'] },
    ],
  },
  {
    slug: 'terms',
    title: 'Conditions d’utilisation',
    summary: 'Les règles d’usage de cette instance privée.',
    sections: [
      { h: 'Objet et accès', p: ['Summyvoc transcrit des enregistrements et génère des documents d’aide (comptes rendus, fiches, quiz). L’accès est réservé aux personnes ayant reçu un compte de l’administrateur. Votre compte est personnel : ne partagez pas votre mot de passe.'] },
      { h: 'Usage autorisé', ul: [
        'Enregistrer ou importer uniquement des contenus que vous avez le droit de traiter.',
        'Informer les personnes enregistrées et obtenir leur accord quand la loi l’exige.',
        'Ne pas utiliser l’outil pour du contenu illicite, pour porter atteinte à la vie privée de tiers, ni pour perturber le service (par exemple en dépassant volontairement les limites).',
      ] },
      { h: 'Résultats générés par l’IA', p: ['La transcription et les documents sont produits automatiquement et peuvent contenir des erreurs (mots mal compris, omissions, contresens). Relisez avant toute décision importante, juridique, médicale ou financière. L’IA est conçue pour ne s’appuyer que sur la transcription, mais ne peut pas être garantie infaillible.'] },
      { h: 'Disponibilité et limites', p: ['Le service repose sur des offres gratuites : il peut être lent, se mettre en veille ou refuser des traitements lorsque des quotas sont atteints. Des limites quotidiennes par utilisateur s’appliquent. Aucune disponibilité n’est garantie.'] },
      { h: 'Suspension et suppression', p: ['L’administrateur peut suspendre ou supprimer un compte en cas d’usage contraire à ces conditions. Vous pouvez supprimer votre compte à tout moment depuis les Paramètres.'] },
      { h: 'Propriété', p: ['Vos contenus vous appartiennent. Vous accordez uniquement le droit technique de les traiter pour fournir le service.'] },
    ],
  },
  {
    slug: 'recording',
    title: 'Information des participants',
    summary: 'Ce qu’il faut dire avant d’enregistrer une réunion ou un cours.',
    sections: [
      { h: 'Pourquoi c’est important', p: ['Dans de nombreux pays, dont la France, enregistrer les paroles d’une personne sans qu’elle le sache ni l’accepte peut être sanctionné pénalement. Une réunion professionnelle ou un cours demandent aussi d’informer les participants de la finalité de l’enregistrement.'] },
      { h: 'Avant chaque enregistrement', ul: [
        'Annoncez-le à voix haute au début, et si possible par écrit (invitation, chat de la réunion).',
        'Indiquez pourquoi (compte rendu, révision), qui y aura accès, et combien de temps le texte sera conservé.',
        'Précisez que l’audio est traité par un service d’IA externe puis supprimé, et que seul le texte est conservé.',
        'Laissez la possibilité de refuser : si une personne s’oppose, n’enregistrez pas, ou prenez des notes manuelles.',
        'Pour les mineurs ou des contextes sensibles (santé, RH, juridique), demandez conseil avant d’enregistrer.',
      ] },
      { h: 'Ce que fait Summyvoc', ul: [
        'Avant chaque enregistrement, vous devez cocher que les participants ont été informés.',
        'Seul le son est capté. Lors d’un partage d’écran ou d’onglet, la vidéo est ignorée immédiatement et jamais conservée.',
        'L’audio est supprimé du serveur au plus tard 7 jours après la transcription (vous pouvez le réécouter ou le télécharger d’ici là) ; vous pouvez le supprimer à tout moment.',
      ] },
      { h: 'Message type à copier', p: ['Bonjour à tous, je vais enregistrer cette réunion pour en produire un compte rendu écrit. L’audio est transcrit par un service d’intelligence artificielle puis supprimé ; seul le texte est conservé, uniquement accessible à moi-même, jusqu’à ce que je le supprime. Si quelqu’un s’y oppose, dites-le maintenant et je n’enregistrerai pas.'] },
    ],
  },
  {
    slug: 'cookies',
    title: 'Cookies et stockage local',
    summary: 'Ce qui est enregistré dans votre navigateur.',
    sections: [
      { h: 'Uniquement du strictement nécessaire', p: ['Summyvoc n’utilise ni cookie publicitaire, ni outil de mesure d’audience, ni traceur tiers. Les éléments ci-dessous sont indispensables au fonctionnement : ils ne nécessitent donc pas de bandeau de consentement.'] },
      { h: 'Ce qui est stocké', ul: [
        'Cookie « sv_session » : maintient votre connexion. Inaccessible au JavaScript (HttpOnly), transmis uniquement en HTTPS, valable 7 jours d’inactivité.',
        'Cookie « sv_notion_state » : protège la connexion à Notion contre la falsification. Il dure 10 minutes et n’existe que pendant la connexion.',
        'Stockage local « sv-theme » : mémorise votre choix de thème clair/sombre.',
      ] },
      { h: 'Les supprimer', p: ['Se déconnecter supprime la session. Vous pouvez aussi effacer les données du site dans votre navigateur ; il faudra simplement vous reconnecter.'] },
    ],
  },
];

export const bySlug = (slug?: string) => LEGAL.find((d) => d.slug === slug);

export interface Faq { q: string; a: string; group: string }
export const FAQ: Faq[] = [
  { group: 'Démarrer', q: 'Comment fonctionne Summyvoc ?', a: 'Vous enregistrez une conversation (ou importez un fichier audio/vidéo). Elle est transcrite avec les horodatages, puis l’IA peut en tirer un compte rendu, une fiche de révision, un quiz, des flashcards, ou répondre à vos questions en citant les passages.' },
  { group: 'Démarrer', q: 'Quel navigateur utiliser ?', a: 'Chrome ou Edge sur ordinateur (Windows 11 de préférence). Ce sont les seuls à permettre de capter le son de l’ordinateur ou d’un onglet. Firefox et Safari conviennent pour lire et gérer vos contenus, pas pour enregistrer le son système.' },
  { group: 'Enregistrer', q: 'Quelle source audio choisir ?', a: 'Microphone : votre voix (cours, notes, entretien). Audio système : le son de l’ordinateur (Teams, Discord, lecteur). Onglet : le son d’un seul onglet (YouTube, formation). Micro + audio système : votre voix et celle des autres pendant une réunion — utilisez un casque.' },
  { group: 'Enregistrer', q: 'Comment enregistrer une réunion Teams ?', a: 'Choisissez « Micro + audio système », cliquez sur « Tester l’audio », sélectionnez « Écran entier » puis cochez « Partager l’audio du système » dans la fenêtre du navigateur. Portez un casque pour éviter l’écho. Partager seulement une fenêtre ne transmet pas le son sous Windows.' },
  { group: 'Enregistrer', q: 'Pourquoi « Aucun son reçu » ?', a: 'La source partagée n’a pas fourni d’audio. Recommencez en cochant la case « Partager l’audio », en choisissant « Écran entier » (audio système) ou un onglet (audio d’onglet). Sinon, utilisez le micro seul, ou exportez l’audio depuis l’application source et importez le fichier.' },
  { group: 'Enregistrer', q: 'Mon enregistrement est-il sauvegardé si ma connexion coupe ?', a: 'Oui : l’audio est envoyé au serveur par petits segments toutes les 5 secondes, avec nouvelle tentative automatique. Si la connexion ne revient pas, les segments en attente partent dès qu’elle revient tant que l’onglet reste ouvert. Ne fermez pas l’onglet pendant un enregistrement.' },
  { group: 'Importer', q: 'Quels fichiers puis-je importer ?', a: 'WAV, MP3, M4A, AAC, OGG, FLAC, WebM, MP4 et MOV. Pour une vidéo, seule la piste audio est utilisée. La taille maximale est indiquée sur la page d’import.' },
  { group: 'Transcription', q: 'Combien de temps dure la transcription ?', a: 'Elle se fait par tranches de 10 minutes et le texte apparaît au fur et à mesure. Une heure d’audio demande quelques minutes. Si le service d’IA est saturé, Summyvoc réessaie automatiquement.' },
  { group: 'Transcription', q: 'La transcription a échoué, que faire ?', a: 'Lisez le message dans le bandeau. Si le fichier temporaire a disparu (redémarrage du serveur), l’enregistrement passe en « En attente du fichier » : renvoyez le même fichier audio avec le bouton « Renvoyer le fichier audio », la transcription reprend toute seule et les parties déjà transcrites sont conservées. Sinon, supprimez l’enregistrement et réimportez le fichier.' },
  { group: 'Transcription', q: 'Peut-on savoir qui parle ?', a: 'Non, pas pour l’instant : la reconnaissance vocale ne distingue pas les intervenants. Vous pouvez corriger le texte à la main (icône crayon sur chaque segment).' },
  { group: 'Documents', q: 'L’IA peut-elle inventer des choses ?', a: 'Elle est contrainte de ne s’appuyer que sur la transcription et de dire « non précisé » quand une information manque, mais aucune IA n’est infaillible. Les comptes rendus citent les passages [hh:mm:ss] pour que vous puissiez vérifier.' },
  { group: 'Documents', q: 'Mes modifications sont-elles perdues si je régénère ?', a: 'Non. Si vous avez modifié un document, Summyvoc demande confirmation avant de le régénérer, et l’ancienne version reste dans l’onglet « Versions » (restauration et comparaison possibles). Vous pouvez aussi ne régénérer qu’une seule section.' },
  { group: 'Documents', q: 'Pourquoi la génération est-elle lente sur un long enregistrement ?', a: 'Un long enregistrement est résumé en plusieurs étapes pour respecter les limites du service d’IA gratuit. Cela peut prendre plusieurs minutes ; vous pouvez quitter la page, mais gardez l’application ouverte dans un onglet.' },
  { group: 'Quiz', q: 'Comment sont corrigés les quiz ?', a: 'Les QCM, vrai/faux et textes à trous sont corrigés automatiquement avec explications. Pour une question ouverte, vous comparez avec la réponse modèle et vous vous auto-évaluez. Vous pouvez refaire uniquement les questions ratées.' },
  { group: 'Chat', q: 'Comment fonctionnent les citations du chat ?', a: 'Chaque réponse indique ses sources [S1], [S2]… Cliquez dessus pour ouvrir la transcription au passage cité. Si l’information n’est pas dans l’enregistrement, l’IA le dit.' },
  { group: 'Recherche', q: 'Comment chercher dans tous mes contenus ?', a: 'Appuyez sur Ctrl + K (ou cliquez sur « Rechercher »). La recherche ignore les accents et la casse, couvre titres, transcriptions, comptes rendus, fiches et dossiers, et propose des filtres par type, langue et date.' },
  { group: 'Exports', q: 'Quels formats d’export existent ?', a: 'PDF, Word (DOCX), Markdown, texte brut et sous-titres SRT, pour la transcription, le compte rendu, la fiche, le quiz (avec ou sans correction) ou un document complet.' },
  { group: 'Exports', q: 'Comment envoyer vers Notion ?', a: 'Allez dans Intégrations → « Connecter Notion », autorisez l’accès, choisissez la page ou base de destination, puis exportez depuis l’onglet « Exports » d’un enregistrement. Un nouvel export met à jour la même page. Un bouton « Ouvrir dans Notion » apparaît ensuite.' },
  { group: 'Exports', q: 'Et NotebookLM ?', a: 'Google ne propose pas de connexion automatique pour les comptes personnels. Exportez la transcription en PDF ou Markdown, puis ajoutez-la comme source dans NotebookLM (mode d’emploi dans l’onglet « Exports »).' },
  { group: 'Compte', q: 'J’ai oublié mon mot de passe.', a: 'Demandez à l’administrateur de le réinitialiser : il vous enverra un mot de passe temporaire à changer à la première connexion.' },
  { group: 'Compte', q: 'Que voit l’administrateur ?', a: 'Les comptes et des statistiques d’usage (nombre d’enregistrements, minutes, requêtes). Il ne voit pas le contenu de vos enregistrements, transcriptions ou documents.' },
  { group: 'Compte', q: 'Comment supprimer mes données ?', a: 'Paramètres → « Supprimer toutes mes données » (le compte est conservé) ou « Supprimer mon compte ». Chaque enregistrement peut aussi être supprimé individuellement. La suppression est définitive.' },
  { group: 'Limites', q: 'Que signifie « quota atteint » ?', a: 'Des limites quotidiennes (minutes transcrites, requêtes à l’IA) répartissent l’usage gratuit entre les utilisateurs. Elles se remettent à zéro chaque jour (à minuit UTC). L’administrateur peut les ajuster.' },
  { group: 'Limites', q: 'Le site met du temps à répondre au premier clic.', a: 'L’hébergement gratuit se met en veille après 15 minutes sans activité et met jusqu’à une minute à se réveiller. Ensuite, tout est rapide.' },
];
