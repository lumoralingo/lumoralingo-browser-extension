// Extension message catalog for fr-FR.
const messages = {
  "common.account": "Compte",
  "common.active": "Actif",
  "common.activate": "Activer",
  "common.backend": "Backend",
  "common.cancel": "Annuler",
  "common.checking": "Vérification…",
  "common.clear": "Effacer",
  "common.custom": "Personnalisé",
  "common.deactivate": "Désactiver",
  "common.delete": "Supprimer",
  "common.diagnostics": "Diagnostic",
  "common.duplicate": "Dupliquer",
  "common.email": "E-mail",
  "common.hide": "Masquer",
  "common.inactive": "Inactif",
  "common.loading": "Chargement…",
  "common.none": "Aucun",
  "common.notLoaded": "Non chargé",
  "common.notSet": "Non défini",
  "common.optional": "Facultatif",
  "common.password": "Mot de passe",
  "common.refresh": "Actualiser",
  "common.retry": "Réessayer",
  "common.saved": "Enregistré automatiquement.",
  "common.settings": "Paramètres",
  "common.show": "Afficher",
  "common.signedIn": "Connecté",
  "common.signedOut": "Déconnecté",
  "common.unavailable": "Indisponible",
  "common.unknown": "Inconnu",
  "manifest.name": "Surligneur de mots LumoraLingo",
  "manifest.description":
    "Surligne les mots à apprendre dans les pages web et les sous-titres, avec des dictionnaires, traductions et recherches assistées par IA configurables.",
  "manifest.actionTitle": "Ouvrir l’historique LumoraLingo",
  "brand.extension": "Extension LumoraLingo",
  "localization.heading": "Langue",
  "localization.description":
    "Choisissez la langue de l’interface et celle des explications détaillées.",
  "localization.uiLocale": "Langue de l’interface",
  "localization.uiLocaleHint":
    "Modifie les pages, menus et commandes de recherche de l’extension. Le premier choix est déterminé à partir de la langue du navigateur, puis enregistré.",
  "localization.explanationLocale": "Langue de l’explication détaillée",
  "localization.explanationLocaleHint":
    "Utilisée uniquement pour la dernière étape de l’explication par IA. Les étapes en anglais et en anglais simplifié restent en anglais.",
  "localization.english": "English (United States)",
  "localization.chineseSimplified": "简体中文",
  "localization.chineseTraditional": "繁體中文",
  "localization.japanese": "日本語",
  "localization.korean": "한국어",
  "localization.spanishLatinAmerica": "Español (Latinoamérica)",
  "localization.portugueseBrazil": "Português (Brasil)",
  "localization.french": "Français (France)",
  "localization.german": "Deutsch (Deutschland)",
  "localization.russian": "Русский",
  "localization.arabic": "العربية",
  "localization.hindi": "हिन्दी",
  "localization.indonesian": "Bahasa Indonesia",
  "localization.vietnamese": "Tiếng Việt",
  "localization.thai": "ไทย",
  "options.documentTitle": "Paramètres de LumoraLingo",
  "options.skip": "Accéder aux paramètres",
  "options.subtitle":
    "Gérez le surlignage, les recherches et les fournisseurs d’IA. Votre configuration reste dans le stockage de l’extension.",
  "options.localBadge": "Paramètres enregistrés localement",
  "options.sections.aria": "Sections des paramètres",
  "options.sections.label": "Sections",
  "options.nav.wordLists": "Listes de mots",
  "options.nav.siteAccess": "Accès aux sites",
  "options.nav.lookupProviders": "Fournisseurs de recherche",
  "options.nav.aiExplanations": "Explications par IA",
  "options.account.title": "Compte LumoraLingo",
  "options.account.description":
    "Connectez un backend cloud ou auto-hébergé avec un compte existant.",
  "options.account.status": "État",
  "options.account.highlightSync": "Synchronisation du surlignage",
  "options.account.backendOrigin": "Origine du backend",
  "options.account.backendOriginHint":
    "Origine uniquement. Les backends de production nécessitent HTTPS. Localhost peut utiliser HTTP.",
  "options.account.signIn": "Se connecter",
  "options.account.refreshHighlight": "Actualiser l’état du surlignage",
  "options.account.signOut": "Se déconnecter",
  "options.account.passwordHint":
    "Le mot de passe sert uniquement à la demande de connexion actuelle et n’est pas stocké par l’extension. L’inscription n’est pas disponible dans cette version.",
  "options.account.syncHint":
    "Une fois connecté, les recherches de mots et d’expressions surlignées interrogent en parallèle les dictionnaires activés du compte LumoraLingo. Ajouter à l’apprentissage enregistre d’abord localement, puis synchronise le terme, l’URL et le titre de la page ainsi que le contexte de la phrase.",
  "options.account.wordbooks": "Carnets de mots partagés",
  "options.account.wordbooksHint":
    "Gérez les carnets actifs du compte LumoraLingo connecté. Les modifications s’appliquent à tous les clients après revalidation du surlignage.",
  "options.account.wordbooksSignedOut":
    "Connectez-vous pour gérer les carnets partagés.",
  "options.account.uploadWordbook": "Importer un carnet TXT ou CSV",
  "options.account.uploadWordbookHint":
    "Le format TXT utilise une entrée par ligne. Le CSV utilise la colonne word, term ou phrase, ou la première colonne. Le nom du fichier devient celui du carnet.",
  "options.account.upload": "Importer le carnet",
  "options.account.refreshList": "Actualiser la liste",
  "options.wordLists.title": "Listes de mots hors ligne",
  "options.wordLists.description":
    "Importez des mots à apprendre et exportez ceux que vous avez collectés.",
  "options.wordLists.imported": "Liste importée",
  "options.wordLists.unknown": "Mots inconnus",
  "options.wordLists.cloudSync": "Synchronisation cloud",
  "options.wordLists.revision": "Révision",
  "options.wordLists.import": "Importer une liste TXT ou CSV",
  "options.wordLists.importHint":
    "Un mot par ligne. L’importation d’une nouvelle liste remplace la liste actuelle.",
  "options.wordLists.importButton": "Importer la liste",
  "options.wordLists.exportTxt": "Exporter en TXT",
  "options.wordLists.exportJson": "Exporter en JSON",
  "options.wordLists.syncNow": "Synchroniser maintenant",
  "options.wordLists.clear": "Effacer les mots collectés",
  "options.sites.title": "Activation des sites",
  "options.sites.description":
    "Choisissez les sites sur lesquels le surlignage peut fonctionner.",
  "options.sites.allowed": "Hôtes autorisés",
  "options.sites.onePerLine": "Un nom d’hôte par ligne.",
  "options.sites.blocked": "Hôtes bloqués",
  "options.sites.blockedHint":
    "Les hôtes bloqués sont prioritaires sur les hôtes autorisés.",
  "options.sites.all": "Activer le surlignage sur tous les sites",
  "options.sites.reconfirmation":
    "Les paramètres d’accès aux sites ont été mis à niveau, l’ancien réglage pour tous les sites a donc été désactivé. Choisissez des hôtes autorisés ou réactivez explicitement l’accès à tous les sites.",
  "options.sites.localhost": "Activer localhost automatiquement",
  "options.sites.youtubeCaptions":
    "Activer le surlignage dans les sous-titres YouTube",
  "options.sites.youtubeCaptionHistoryCount": "Sous-titres précédents affichés au survol",
  "options.sites.youtubeCaptionHistoryHint": "Choisissez le nombre de sous-titres précédents affichés au survol des sous-titres YouTube. Valeur par défaut : 2. Réglez sur 0 pour les masquer.",
  "options.sites.youtubeTracking":
    "Compter la lecture active de YouTube comme temps d’étude",
  "options.sites.youtubeTrackingHint":
    "Le suivi du temps d’étude pendant la lecture est activé par défaut pour les nouvelles installations et peut être désactivé à tout moment. Lorsqu’il est activé et que vous êtes connecté, l’extension envoie uniquement le nombre cumulé de secondes actives et votre date locale au backend LumoraLingo. Elle n’envoie ni l’identité, ni le titre, ni l’URL, ni les sous-titres de la vidéo.",
  "options.providers.title": "Fournisseurs de dictionnaire et de traduction",
  "options.providers.description":
    "Combinez plusieurs sources dans chaque résultat de recherche.",
  "options.providers.dictionaries": "Dictionnaires",
  "options.providers.dictionariesHint":
    "Définitions et exemples. Les dictionnaires activés dans le compte LumoraLingo sont inclus automatiquement.",
  "options.providers.account": "Compte LumoraLingo",
  "options.providers.accountSignedOut":
    "Connectez-vous pour voir les dictionnaires enregistrés.",
  "options.providers.translations": "Traductions",
  "options.providers.translationsHint": "Texte traduit facultatif",
  "options.providers.primaryId": "ID du fournisseur principal",
  "options.providers.primaryIdHint":
    "Utilisé comme fournisseur de dictionnaire historique ou de secours.",
  "options.providers.targetLanguage": "Langue de traduction",
  "options.providers.targetLanguageHint":
    "Balise de langue BCP 47 utilisée par les fournisseurs de traduction.",
  "options.providers.backendUrl": "URL du backend",
  "options.providers.popupAppearance": "Apparence de la fenêtre de recherche",
  "options.providers.popupLight": "Clair translucide (par défaut)",
  "options.providers.popupDark": "Gris foncé",
  "options.providers.popupHint":
    "Contrôle les fenêtres de résultats. La petite barre d’actions sur les mots continue de s’adapter à la page située derrière.",
  "options.providers.advanced":
    "Identifiants et paramètres avancés du fournisseur",
  "options.providers.backendToken": "Jeton Bearer du backend",
  "options.providers.refreshToken": "Jeton d’actualisation du backend",
  "options.providers.customJson": "JSON de fournisseur HTTP personnalisé",
  "options.providers.myMemoryEmail": "E-mail MyMemory",
  "options.providers.googleKey": "Clé API Google Translate",
  "options.providers.microsoftKey": "Clé API Microsoft Translator",
  "options.providers.microsoftRegion": "Région Microsoft",
  "options.providers.deepLKey": "Clé API DeepL",
  "options.providers.deepLUrl": "URL de l’API DeepL",
  "options.providers.deepLXUrl": "URL DeepLX",
  "options.providers.deepLXKey": "Clé API DeepLX",
  "options.providers.timeout": "Délai de recherche (ms)",
  "options.providers.sendContext":
    "Envoyer le contexte de la phrase lors de la recherche",
  "options.providers.fixtureDiagnostics":
    "Publier les diagnostics des données de test dans la page pour Playwright",
  "options.llm.title": "Explications contextuelles par IA",
  "options.llm.description":
    "Conservez plusieurs configurations LLM et passez de l’une à l’autre en un clic.",
  "options.llm.explain": "Expliquer le sens sélectionné dans son contexte",
  "options.llm.enabledHint":
    "L’IA ne s’exécute que si la phrase a un contexte et si le profil actif est prêt.",
  "options.llm.enableTitle": "Activer les explications contextuelles par IA",
  "options.llm.inlineGloss": "Survoler pour afficher les définitions brèves",
  "options.llm.inlineGlossHint":
    "Le premier survol d’un élément surligné génère et affiche sa définition ; les survols suivants réutilisent le cache. Appuyez deux fois sur Ctrl (deux fois sur Command sous macOS) pour afficher ou masquer toutes les définitions de la page actuelle. Actualiser ou quitter la page rétablit le mode survol.",
  "options.llm.inlineGlossTitle": "Activer les définitions brèves au survol",
  "options.llm.profilesAria": "Profils LLM",
  "options.llm.addPreset": "Ajouter depuis un préréglage",
  "options.llm.presetAria": "Préréglage du fournisseur",
  "options.llm.addProvider": "+ Ajouter un fournisseur",
  "options.llm.savedProviders": "Fournisseurs enregistrés",
  "options.llm.savedAria": "Fournisseurs LLM enregistrés",
  "options.llm.empty": "Ajoutez un préréglage pour commencer.",
  "options.llm.noneSelected": "Aucun fournisseur sélectionné",
  "options.llm.noneSelectedHint":
    "Choisissez un préréglage à gauche pour créer une configuration.",
  "options.llm.configuration": "Configuration du fournisseur",
  "options.llm.configurationHint":
    "Chaque profil conserve son propre endpoint, sa clé, son modèle et son prompt.",
  "options.llm.customHint":
    "Configurez une API compatible avec l’un des protocoles de requête pris en charge.",
  "options.llm.profileName": "Nom du profil",
  "options.llm.requestProtocol": "Protocole de requête",
  "options.llm.baseUrl": "URL de base",
  "options.llm.modelId": "ID du modèle",
  "options.llm.apiKey": "Clé API",
  "options.llm.apiKeyPlaceholder":
    "Stockée uniquement dans le stockage de l’extension",
  "options.llm.advanced": "Paramètres de compatibilité avancés",
  "options.llm.endpointPath": "Chemin de l’endpoint",
  "options.llm.endpointHintBefore":
    "Relatif à l’URL de base, ou une URL absolue. Utilisez",
  "options.llm.endpointHintAfter": "dans les chemins Gemini.",
  "options.llm.keyPlacement": "Emplacement de la clé API",
  "options.llm.bearer": "Authorization: Bearer",
  "options.llm.customHeader": "En-tête personnalisé",
  "options.llm.queryParameter": "Paramètre de requête",
  "options.llm.noAuth": "Aucune (serveur local)",
  "options.llm.keyHeader": "En-tête de clé API",
  "options.llm.headerPrefix": "Préfixe de la valeur d’en-tête",
  "options.llm.initialTimeout": "Délai initial ou d’inactivité (ms)",
  "options.llm.temperature": "Température",
  "options.llm.maxTokens": "Nombre maximal de jetons de sortie",
  "options.llm.tokenField": "Champ de jetons OpenAI",
  "options.llm.reasoning": "Raisonnement",
  "options.llm.reasoningOff": "Désactivé (par défaut)",
  "options.llm.providerDefault": "Valeur par défaut du fournisseur",
  "options.llm.minimal": "Minimal",
  "options.llm.low": "Faible",
  "options.llm.medium": "Moyen",
  "options.llm.high": "Élevé",
  "options.llm.extraHigh": "Très élevé",
  "options.llm.reasoningHint":
    "Le SDK Vercel AI adapte ce réglage à chaque fournisseur. Les niveaux non pris en charge peuvent être ajustés.",
  "options.llm.requireKey": "Exiger une clé API avant d’exécuter ce profil",
  "options.llm.headers": "En-têtes de requête supplémentaires",
  "options.llm.headersHintBefore": "Utilisez une paire",
  "options.llm.headersHintAfter":
    "par ligne ou un objet JSON. Les en-têtes interdits par le navigateur sont rejetés.",
  "options.llm.customInstruction": "Instruction d’explication personnalisée",
  "options.llm.promptPlaceholder":
    "Ajoutez des instructions sur le ton, le niveau ou la terminologie. Le mot et la phrase sont ajoutés automatiquement.",
  "options.llm.testHint":
    "Le test envoie une courte demande d’explication à ce fournisseur et peut consommer un peu de quota.",
  "options.llm.test": "Tester le fournisseur actif",
  "options.llm.openAiCompatible": "Compatible OpenAI",
  "options.llm.category.official": "API officielles",
  "options.llm.category.clouds": "Clouds compatibles OpenAI",
  "options.llm.category.local": "Environnements locaux",
  "options.llm.category.custom": "Personnalisé",
  "options.llm.presetDescription":
    "Configuration prédéfinie pour les explications contextuelles de {name}.",
  "options.diagnostics.title": "Diagnostic d’exécution",
  "options.diagnostics.description":
    "Exportez une trace limitée et expurgée après un incident réel.",
  "options.diagnostics.enable":
    "Activer l’enregistrement du diagnostic et le panneau de débogage dans la page",
  "options.diagnostics.enableHint":
    "Désactivé par défaut. Activez-le avant de reproduire un problème réel.",
  "options.diagnostics.recording": "Enregistrement",
  "options.diagnostics.build": "Version",
  "options.diagnostics.events": "Événements",
  "options.diagnostics.lastUpdate": "Dernière mise à jour",
  "options.diagnostics.capture": "Capturez avant de réessayer.",
  "options.diagnostics.captureHint":
    "Après un échec, exportez immédiatement afin de ne pas mêler les derniers événements décisifs à une nouvelle tentative réussie. Le paquet exclut texte, URL, titres, sous-titres, identités du compte et des médias, et identifiants.",
  "options.diagnostics.export": "Exporter le paquet de diagnostic",
  "options.diagnostics.refresh": "Actualiser l’état",
  "options.diagnostics.clear": "Effacer le journal de diagnostic",
  "options.diagnostics.retention":
    "Disponible uniquement dans les versions de développement et de test. Les événements les plus anciens sont supprimés lorsque le journal atteint 24 heures, 2 500 événements ou environ 1,5 Mo.",
  "options.status.loadFailed": "Impossible de charger les paramètres.",
  "options.status.diagnoseUpdateFailed":
    "Impossible de mettre à jour le mode Diagnostic.",
  "options.status.confirmDeleteProfile":
    "Cliquez sur « Confirmer la suppression » pour retirer ce profil fournisseur.",
  "options.status.confirmDeleteWordbook":
    "Cliquez à nouveau sur « Confirmer la suppression » pour retirer ce carnet.",
  "options.status.confirmDelete": "Confirmer la suppression",
  "options.status.wordsCleared": "Mots collectés effacés.",
  "options.status.wordsClearFailed": "Impossible d’effacer les mots collectés.",
  "options.status.saveFailed": "Impossible d’enregistrer les paramètres.",
  "options.status.saving": "Enregistrement des modifications…",
  "options.status.switchedProfile": "Profil remplacé par {name}.",
  "options.status.profileAdded": "Profil {name} ajouté.",
  "options.status.profileCreated": "{name} créé.",
  "options.status.profileDeleted": "{name} supprimé.",
  "options.status.untitledProvider": "Fournisseur sans nom",
  "options.status.noModel": "Aucun modèle",
  "options.status.modelNotSet": "Modèle non défini",
  "options.status.addProfile": "Ajoutez un profil fournisseur pour continuer.",
  "options.status.needsSetup": "Configuration requise · {details}",
  "options.status.readyWarning": "Prêt avec avertissement · {details}",
  "options.status.ready":
    "Prêt · L’endpoint, le modèle et l’authentification semblent complets.",
  "options.status.activeExplains":
    "{name} expliquera les mots lorsqu’un contexte de phrase est disponible.",
  "options.status.disabledExplains":
    "Les explications par IA sont désactivées. Le profil actif reste enregistré.",
  "options.status.providerBeforeTest":
    "Ajoutez et sélectionnez un fournisseur avant le test.",
  "options.status.testing": "Test…",
  "options.status.testingProvider": "Envoi d’une courte requête à {name}…",
  "options.status.providerSaved": "Configuration du fournisseur enregistrée.",
  "options.status.providerTestFailed":
    "Échec du test du fournisseur. Consultez le résultat ci-dessus.",
  "options.status.providerTestFailedShort": "Échec du test du fournisseur.",
  "options.status.providerTestSucceeded": "Connexion à {name} réussie.",
  "options.status.providerTestResult":
    "Connexion à {name} avec {model} en {elapsed} ms.{preview}",
  "options.status.importing": "Importation…",
  "options.status.importFailed": "Échec de l’importation.",
  "options.status.importedWords":
    "{imported} mots importés. {ignored} ignorés ; {duplicates} doublons.",
  "options.status.wordListLoadFailed":
    "Impossible de charger l’état de la liste de mots.",
  "options.status.zeroWords": "0 mot",
  "options.status.wordCount.one": "{count} mot",
  "options.status.wordCount.other": "{count} mots",
  "options.status.phraseCount.one": "{count} expression",
  "options.status.phraseCount.other": "{count} expressions",
  "options.status.entriesCount": "{count} entrées",
  "options.status.updatedAt": "mis à jour le {date}",
  "options.status.upToDate": "À jour",
  "options.status.waitingUpload": "{count} en attente d’envoi",
  "options.status.awaitingConfirmation": "{count} en attente de confirmation",
  "options.status.lastAttemptFailed": "La dernière tentative a échoué",
  "options.status.pendingSignedIn":
    "{count} {items} enregistrés localement attendent la synchronisation",
  "options.status.pendingSignedOut":
    "Enregistré localement. Connectez-vous pour synchroniser {count} {items}",
  "options.status.items.one": "élément",
  "options.status.items.other": "éléments",
  "options.status.syncing": "Synchronisation des mots enregistrés localement…",
  "options.status.synced": "Les mots enregistrés localement sont synchronisés.",
  "options.status.stillPending":
    "{count} mots attendent encore la synchronisation.",
  "options.status.syncFailed": "Échec de la synchronisation des mots.",
  "options.status.enabledRegistered":
    "{enabled} activés · {registered} enregistrés{defaults}",
  "options.status.defaultsSuffix": " · valeurs par défaut",
  "options.status.noDictionaries":
    "Aucun dictionnaire enregistré n’est disponible.",
  "options.status.noEnabledDictionaries":
    "Aucun dictionnaire du compte n’est activé.",
  "options.status.dictionariesLoadFailed":
    "Impossible de charger les dictionnaires du compte.",
  "options.status.dictionarySourceState": "{name} est {state} pour ce compte",
  "options.status.enabled": "activé",
  "options.status.notEnabled": "non activé",
  "options.status.sourceUnavailable": "indisponible",
  "options.status.highlightCount.one": "{count} élément",
  "options.status.highlightCount.other": "{count} éléments",
  "options.status.highlightCounts":
    "{effective} effectifs ({unfamiliar} inconnus, {wordbook} du carnet, {mastered} maîtrisés)",
  "options.status.loaded": "chargé",
  "options.status.highlightStale": " · en cache",
  "options.status.refreshingHighlight":
    "Actualisation de l’état du surlignage…",
  "options.status.highlightRefreshFailed":
    "Échec de l’actualisation du surlignage.",
  "options.status.highlightCached":
    "Utilisation de l’état du surlignage en cache ; l’actualisation peut être obsolète.",
  "options.status.highlightRefreshed": "État du surlignage actualisé.",
  "options.status.wordbooksLoadFailed":
    "Impossible de charger les carnets partagés.",
  "options.status.wordbooksLoaded": "{count} carnets partagés chargés.",
  "options.status.noWordbooks": "Aucun carnet partagé pour le moment.",
  "options.status.wordbookMeta": "{entries} · {words} · {phrases} · {state}",
  "options.status.chooseWordbookFile":
    "Choisissez d’abord un fichier de carnet TXT ou CSV.",
  "options.status.uploading": "Importation de {name}…",
  "options.status.wordbookUploadFailed": "Échec de l’importation du carnet.",
  "options.status.wordbookImported":
    "{count} entrées importées dans {name} ({duplicates} doublons).",
  "options.status.wordbookUpdateFailed":
    "Impossible de mettre à jour le carnet.",
  "options.status.wordbookState": "{name} est maintenant {state}.",
  "options.status.wordbookDeleteFailed": "Impossible de supprimer le carnet.",
  "options.status.wordbookDeleted": "Carnet supprimé.",
  "options.status.loginRequired":
    "L’origine du backend, l’e-mail et le mot de passe sont requis.",
  "options.status.backendOriginInvalid":
    "Saisissez une origine de backend HTTP ou HTTPS valide.",
  "options.status.signingIn": "Connexion…",
  "options.status.hostPermissionDenied":
    "L’autorisation d’hôte n’a pas été accordée pour cette origine de backend.",
  "options.status.signInFailed": "Échec de la connexion.",
  "options.status.signedInAs": "Connecté en tant que {email}.",
  "options.status.signingOut": "Déconnexion…",
  "options.status.signOutFailed": "Échec de la déconnexion.",
  "options.status.signedOut": "Déconnecté.",
  "options.status.diagnosticsReadFailed":
    "Impossible de lire l’état du diagnostic.",
  "options.status.diagnosticsOn": "Enregistrement ({mode})",
  "options.status.diagnosticsOff": "Désactivé ({mode})",
  "options.status.eventsRetained":
    "{events}/{maxEvents} · {bytes}/{maxBytes}{rotated}",
  "options.status.eventsRotated": " · {count} supprimés",
  "options.status.noneRetained": "0 conservé",
  "options.status.preparingDiagnostics":
    "Préparation du paquet de diagnostic expurgé…",
  "options.status.exported": "{name} exporté.",
  "options.status.diagnosticExportFailed":
    "Échec de l’exportation du diagnostic.",
  "options.status.clearDiagnosticsConfirm":
    "Effacer le journal de diagnostic d’exécution conservé pour cette version ?",
  "options.status.diagnosticsCleared":
    "Journal de diagnostic d’exécution effacé.",
  "options.status.diagnosticsClearFailed":
    "Impossible d’effacer le diagnostic.",
  "options.status.exportFailed": "Échec de l’exportation.",
  "options.status.permissionWarning":
    "Certaines autorisations du fournisseur n’ont pas été accordées. Les paramètres enregistrés resteront désactivés jusqu’à l’autorisation de l’accès.",
  "options.validation.profileName": "Donnez un nom à ce profil.",
  "options.validation.baseProtocol":
    "L’URL de base doit utiliser HTTP ou HTTPS.",
  "options.validation.baseAbsolute":
    "L’URL de base doit être une URL absolue valide.",
  "options.validation.placeholders":
    "Remplacez les espaces réservés du préréglage par les valeurs du fournisseur.",
  "options.validation.endpointRequired": "Le chemin de l’endpoint est requis.",
  "options.validation.modelRequired": "L’ID du modèle est requis.",
  "options.validation.apiKeyRequired":
    "Une clé API est requise pour ce profil.",
  "options.validation.apiKeyHeader":
    "L’en-tête de clé API doit être un nom d’en-tête HTTP valide.",
  "options.validation.forbiddenApiKeyHeader":
    "Le navigateur n’autorise pas l’en-tête de clé API {name}.",
  "options.validation.queryRequired":
    "Le paramètre de requête de la clé API est requis.",
  "options.validation.unencryptedHttp":
    "Ce fournisseur utilise HTTP non chiffré en dehors de localhost.",
  "options.validation.embeddedCredentials":
    "L’URL de base ne doit pas contenir d’identifiants intégrés.",
  "options.validation.unusedApiKey":
    "La clé API enregistrée n’est pas envoyée lorsque l’authentification est définie sur Aucune.",
  "options.validation.maxTokensField":
    "max_completion_tokens affecte uniquement les requêtes compatibles OpenAI.",
  "options.validation.headersObject":
    "Le JSON des en-têtes personnalisés doit être un objet.",
  "options.validation.headersFormat":
    "Les en-têtes personnalisés doivent être un JSON valide ou une paire Header: value par ligne.",
  "options.validation.headerLine":
    "La ligne {line} d’en-tête personnalisé doit utiliser Header: value.",
  "options.validation.headerName":
    "Nom d’en-tête personnalisé non valide : {name}.",
  "options.validation.forbiddenHeader":
    "Le navigateur n’autorise pas l’en-tête personnalisé {name}.",
  "options.validation.headerValue":
    "L’en-tête personnalisé {name} doit avoir une valeur texte, numérique ou booléenne.",
  "options.validation.headerLineBreak":
    "L’en-tête personnalisé {name} contient un saut de ligne non valide.",
  "options.validation.invalid": "Vérifiez cette configuration du fournisseur.",
  "history.documentTitle": "Historique d’apprentissage · LumoraLingo",
  "history.skip": "Accéder à l’historique",
  "history.title": "Historique d’apprentissage",
  "history.subtitle":
    "Vos recherches, classées d’abord par date puis par contenu étudié.",
  "history.summaryAria": "Résumé de l’historique",
  "history.activity": "Activité",
  "history.loadingSummary": "Chargement de votre activité d’apprentissage…",
  "history.loadingTitle": "Chargement de l’historique",
  "history.loadingMessage": "Connexion à votre compte LumoraLingo.",
  "history.loadMore": "Charger plus",
  "history.lookup.one": "1 recherche d’apprentissage chargée.",
  "history.lookup.other": "{count} recherches d’apprentissage chargées{more}.",
  "history.lookup.more": " ; d’autres sont disponibles",
  "history.emptyTitle": "Aucun historique d’apprentissage",
  "history.emptyMessage":
    "Les mots et expressions ajoutés à l’apprentissage apparaîtront ici.",
  "history.signInSummary":
    "Connectez-vous depuis les paramètres pour synchroniser l’historique du compte.",
  "history.unavailableSummary": "Impossible de charger l’historique.",
  "history.signInTitle": "Connectez-vous pour voir l’historique",
  "history.unavailableTitle": "L’historique est indisponible",
  "history.signInMessage":
    "Connectez votre compte LumoraLingo dans les paramètres, puis revenez ici.",
  "history.unavailableMessage":
    "Vérifiez la connexion au backend et réessayez.",
  "history.openSettings": "Ouvrir les paramètres",
  "history.tryAgain": "Réessayer",
  "history.settingsOpenFailed": "Impossible d’ouvrir les paramètres",
  "history.settingsOpenFallback":
    "Ouvrez les options de l’extension depuis votre navigateur.",
  "history.mastered": "Maîtrisé",
  "history.count.one": "{count} recherche",
  "history.count.other": "{count} recherches",
  "history.today": "Aujourd’hui",
  "history.yesterday": "Hier",
  "history.last7Days": "7 derniers jours",
  "history.last30Days": "30 derniers jours",
  "history.earlier": "Plus ancien",
  "history.source.audiobook": "Livre audio",
  "history.source.webPage": "Page web",
  "history.source.book": "Livre",
  "history.source.reading": "Lecture",
  "history.source.podcast": "Podcast",
  "history.source.article": "Article",
  "history.source.sentenceStudy": "Étude de phrases",
  "history.source.youtube": "YouTube",
  "history.source.other": "Autre",
  "captionHistory.previousCaption": "Sous-titre précédent",
  "captionHistory.lastCaption": "Dernier sous-titre",
  "captionHistory.previous": "Précédent",
  "captionHistory.last": "Dernier",
  "captionHistory.lookUpPrevious":
    "Rechercher {term} dans le sous-titre précédent",
  "captionHistory.lookUpLast": "Rechercher {term} dans le dernier sous-titre",
  "lookup.actions": "Actions sur le mot",
  "lookup.lookUp": "Rechercher {term}",
  "lookup.translateSelection": "Traduire la sélection",
  "lookup.markKnown": "Marquer comme connu",
  "lookup.markKnownTerm": "Marquer {term} comme connu",
  "lookup.markLearning": "Marquer comme en cours d’apprentissage",
  "lookup.addLearning": "Ajouter à l’apprentissage",
  "lookup.addUnknown": "Ajouter aux mots inconnus",
  "lookup.context.title": "Contexte",
  "lookup.context.ai": "Contexte IA",
  "lookup.context.loading": "Chargement de l’explication contextuelle…",
  "lookup.context.english": "Anglais",
  "lookup.context.simpleEnglish": "Anglais simplifié",
  "lookup.context.localized": "Explication détaillée",
  "lookup.context.showStage": "Afficher {name}",
  "lookup.context.hideStage": "Masquer {name}",
  "lookup.context.source": "Source : {source}{model}{status}",
  "lookup.context.generating": " · génération…",
  "lookup.context.incomplete": " · incomplet",
  "lookup.context.incompleteTimeout":
    "Réponse incomplète : aucune nouvelle donnée de flux n’est arrivée avant le délai.",
  "lookup.context.incompleteGeneric": "Réponse incomplète.",
  "lookup.context.failed": "Échec de l’explication contextuelle.",
  "lookup.context.didNotFinish":
    "L’explication contextuelle ne s’est pas terminée.",
  "lookup.dictionary": "Dictionnaire",
  "lookup.translation": "Traduction",
  "lookup.dictionaryAndTranslation": "Dictionnaire et traduction",
  "lookup.dictionary.loading": "Chargement du dictionnaire…",
  "lookup.translation.loading": "Chargement de la traduction…",
  "lookup.noDefinition": "Aucune définition trouvée.",
  "lookup.providerIssues": "Problèmes du fournisseur",
  "lookup.providerIssue": "{source} : échec de la requête au fournisseur.",
  "lookup.providerFailed": "Échec de la recherche auprès du fournisseur.",
  "lookup.provider.backendDictionary": "Dictionnaire du backend",
  "lookup.provider.mockDictionary": "Dictionnaire simulé",
  "lookup.provider.customDictionary": "Dictionnaire personnalisé",
  "lookup.authRequired": "Authentification requise.",
  "lookup.timedOut": "La recherche a dépassé le délai.",
  "lookup.reloaded": "L’extension a été rechargée. Actualisez cette page.",
  "lookup.failed": "Échec de la recherche.",
  "lookup.retry": "Réessayer",
  "lookup.chooseWordbookTerm": "Choisir le terme du carnet",
  "lookup.wordbook.add": "Ajouter au carnet",
  "lookup.wordbook.remove": "Retirer du carnet",
  "lookup.wordbook.adding": "Ajout au carnet",
  "lookup.wordbook.removing": "Retrait du carnet",
  "lookup.wordbook.addTerm": "Ajouter « {term} » au carnet",
  "lookup.wordbook.removeTerm": "Retirer « {term} » du carnet",
  "lookup.wordbook.addingTerm": "Ajout de « {term} » au carnet",
  "lookup.wordbook.removingTerm": "Retrait de « {term} » du carnet",
  "lookup.wordbook.retryAdd": "Réessayer l’ajout au carnet",
  "lookup.wordbook.retryRemove": "Réessayer le retrait du carnet",
  "lookup.wordbook.retryAddTerm": "Réessayer d’ajouter « {term} » au carnet",
  "lookup.wordbook.retryRemoveTerm":
    "Réessayer de retirer « {term} » du carnet",
  "lookup.wordbook.savedSignIn":
    "Enregistré localement. Connectez-vous pour synchroniser.",
  "lookup.wordbook.savedPending":
    "Enregistré localement. Synchronisation en attente.",
  "lookup.dictionary.phrasalVerbs": "Verbes à particule",
  "lookup.dictionary.phrases": "Expressions",
  "lookup.dictionary.idioms": "Expressions idiomatiques",
  "lookup.dictionary.frequency": "Fréquence {value}/5",
  "lookup.dictionary.ukAudio": "Audio britannique",
  "lookup.dictionary.usAudio": "Audio américain",
  "lookup.dictionary.pronunciationAudio": "Audio de prononciation",
  "lookup.dictionary.audio": "Audio",
  "lookup.dictionary.audioNumber": "Audio {number}",
  "lookup.dictionary.playAudio": "Lire {label}",
  "lookup.dictionary.audioUnavailable": "{label} est indisponible",
  "lookup.dictionary.forms": "Formes",
  "lookup.dictionary.translate": "Traduire",
  "lookup.dictionary.hideTranslation": "Masquer la traduction",
  "lookup.dictionary.wordOrigin": "Origine du mot",
  "lookup.dictionary.verbTable": "Tableau des verbes",
  "lookup.dictionary.thesaurus": "Thésaurus",
  "lookup.dictionary.collocations": "Collocations",
  "lookup.dictionary.extraExamples": "Exemples supplémentaires",
  "lookup.dictionary.simpleForms": "Formes simples",
  "lookup.dictionary.continuousForms": "Formes continues",
  "learning.adding": "Ajout…",
  "learning.addFailed": "Impossible d’ajouter ce mot à l’apprentissage.",
  "learning.retry": "Réessayer : {action}",
  "learning.retryAdd": "Réessayer l’ajout",
  "learning.added": "Ajouté",
  "learning.alreadyAdded": "Déjà ajouté",
  "learning.saving": "Enregistrement…",
  "learning.retryMarkKnown": "Réessayer de marquer comme connu",
  "learning.markKnownFailed": "Impossible de marquer ce mot comme connu.",
  "learning.markedKnown": "Marqué comme connu",
  "learning.retryMarkLearning": "Réessayer de marquer comme en apprentissage",
  "learning.markLearningFailed":
    "Impossible de marquer ce mot comme en apprentissage.",
  "learning.refreshFailed":
    "Enregistré, mais l’état actualisé du surlignage est indisponible.",
  "diagnostic.drawerAria": "Commandes de diagnostic Lumora",
  "diagnostic.toggle": "Diagnostic",
  "diagnostic.eyebrow": "DÉBOGAGE LUMORA",
  "diagnostic.heading": "Enregistrement du diagnostic",
  "diagnostic.collapse": "Réduire le panneau de diagnostic",
  "diagnostic.readingStatus": "Lecture de l’état de capture…",
  "diagnostic.rotation":
    "Rotation à 24 heures, 2 500 événements ou environ 1,5 Mo. Les événements les plus anciens sont supprimés en premier.",
  "diagnostic.reproduce":
    "Reproduisez une fois, puis marquez le problème avant de réessayer.",
  "diagnostic.mark": "Marquer le problème",
  "diagnostic.export": "Ouvrir la page d’exportation",
  "diagnostic.stop": "Arrêter le diagnostic",
  "diagnostic.statusUnavailable":
    "Enregistrement · état temporairement indisponible",
  "diagnostic.issueMarked":
    "Problème marqué à {time}. Exportez avant de réessayer.",
  "diagnostic.exportOpened": "Page d’exportation du diagnostic ouverte.",
  "diagnostic.actionFailed":
    "L’action de diagnostic a échoué. Ouvrez les paramètres de l’extension et réessayez.",
  "diagnostic.summary":
    "Enregistrement · {events}/{maxEvents} événements · {bytes}/{maxBytes}{rotated}",
  "diagnostic.rotated": " · {count} supprimés",
  "contextMenu.disable": "Désactiver le surlignage sur ce site",
  "contextMenu.enable": "Activer le surlignage sur ce site",
};

export default Object.freeze(messages);
