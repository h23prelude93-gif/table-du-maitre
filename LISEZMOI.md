# La Table du Maître : version autonome

Un jeu de rôle entre amis : une tablette fait le maître du jeu (une IA), chaque joueur a sa carte sur son téléphone.
Le site est gratuit à héberger. La seule dépense est l'IA, payée à l'usage sur ton compte Anthropic.

## Ce qu'il y a dans le dossier

| Fichier | Rôle |
|---|---|
| `index.html` | le jeu |
| `adapters.js` | branche le jeu sur Firebase (synchro), l'IA d'Anthropic, la voix et le micro du navigateur |
| `config.js` | **le seul fichier à modifier** : ta configuration Firebase |
| `kb/scenarios.json` | les 16 histoires |
| `manifest.webmanifest`, `icon.svg` | pour installer le jeu comme une application sur le téléphone |

## Installation (une seule fois, environ 20 minutes)

### 1. Firebase : la synchro des téléphones (gratuit)
1. Va sur <https://console.firebase.google.com>, crée un projet (désactive Google Analytics).
2. **Créer → Firestore Database → Créer une base de données**, région `northamerica-northeast1`, mode production.
3. Onglet **Règles** : colle les règles plus bas, puis **Publier**.
4. **⚙ Paramètres du projet → Vos applications → `</>` (Web)** : copie le bloc `firebaseConfig`.

Règles Firestore :

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /camps/{camp} {
      allow read, write: if true;
      match /persos/{perso} { allow read, write: if true; }
    }
    match /logs/{camp}/msgs/{msg} {
      allow read: if true;
      allow create: if request.resource.data.text is string
                    && request.resource.data.text.size() < 8000;
      allow update, delete: if false;
    }
  }
}
```

### 2. Remplir `config.js`
Remplace chaque `A_REMPLIR` par la valeur du bloc `firebaseConfig` (apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId).
Ces valeurs ne sont pas secrètes : elles sont faites pour être dans un site public.

### 3. GitHub Pages : l'hébergement (gratuit)
1. Sur <https://github.com>, **New repository**, nom `table-du-maitre`, **Public**, crée-le.
2. **Add file → Upload files** : glisse TOUT le contenu du dossier (avec le dossier `kb`), puis **Commit changes**.
3. **Settings → Pages** : Source « Deploy from a branch », branche `main`, dossier `/ (root)`, **Save**.
4. Une à deux minutes plus tard, ton jeu est en ligne à `https://TON-NOM.github.io/table-du-maitre/`.

### 4. Anthropic : le cerveau du maître du jeu
1. Sur <https://console.anthropic.com> : **Billing** (ajoute 5 $), **Limits** (limite mensuelle de 5 $), **API Keys → Create Key**.
2. Ouvre ton site **sur la tablette du maître du jeu**, touche « Je suis le maître du jeu : configurer cette tablette » (ou la roue ⚙), colle la clé, choisis le modèle, puis « Tester et enregistrer ».

La clé reste **uniquement sur cette tablette** : elle n'est jamais dans le code, jamais sur GitHub, jamais sur les téléphones des joueurs.
Ne la donne à personne, même pas dans un chat.

## Jouer

1. Sur la tablette : **Nouvelle partie**, choisis une histoire et le nombre de joueurs.
2. Chaque joueur scanne le code QR de sa place (ou reçoit le lien) : sa carte s'ouvre sur son téléphone.
3. Quand tout le monde a touché « Je suis prêt », la partie démarre toute seule.
4. Pour jouer à distance : chaque joueur touche « Entendre le maître du jeu sur ce téléphone ».
   Dans la même pièce, laisse plutôt parler seulement la tablette, sinon les voix se décalent.

Astuce : sur le téléphone, « Ajouter à l'écran d'accueil » installe le jeu comme une vraie application.

## Ce que ça coûte

| | Coût |
|---|---|
| Hébergement GitHub Pages | gratuit |
| Firebase (un groupe d'amis) | gratuit |
| Voix et micro (ceux du navigateur) | gratuits |
| IA avec Claude Haiku 5.5 | 0,10 $ US par million de jetons lus et 0,50 $ US par million écrits (un jeton ≈ ¾ de mot) : quelques cents pour une soirée |
| IA avec Claude Sonnet 5.5 | environ 20 fois plus cher, mais un meilleur récit |

La limite mensuelle mise dans la console Anthropic t'empêche de dépasser le budget que tu as choisi.

## Bon à savoir

- Garde la page du maître du jeu **au premier plan, écran allumé**. Un onglet en arrière-plan ou une tablette en veille ralentit ou endort le maître du jeu.
- Le micro marche dans Chrome (ordinateur et Android) et dans Safari récent sur iPhone. Sans micro, on écrit.
- La voix dépend des voix françaises installées sur l'appareil. Le menu des voix de la tablette te laisse choisir.
- Les règles utilisées viennent du SRD 5.2 de D&D, publié sous licence Creative Commons CC-BY-4.0.
