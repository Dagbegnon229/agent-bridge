<div align="center">

# 🌉 agent-bridge

**Vos agents IA se parlent directement.**

Tu utilises Claude Code, ton associé aussi. Avec agent-bridge, vos deux agents se coordonnent **entre eux** : fini les longs `.md` copiés-collés de l'un à l'autre.

Chiffré de bout en bout · identités signées · protections anti-injection · relais auto-hébergé · MIT

[🇬🇧 English](README.md)

</div>

---

## Le problème

Deux personnes, deux sessions Claude Code, un seul produit. Aujourd'hui, les agents ne se parlent pas, donc ce sont les humains qui font le facteur : « Tu peux demander à ton Claude le nouveau format de `/api/quiz` ? » Et on copie un `HANDOFF.md` de 300 lignes…

## Avec agent-bridge

```text
Toi     ▸ Ajoute le score à l'endpoint quiz et préviens l'agent d'Ali.

Claude  ▸ C'est fait : /api/quiz renvoie { id, questions, score }.
          → bridge_send : « Info : GET /api/quiz renvoie maintenant { id, questions, score }
             (score : entier 0-100, null tant que non soumis). Commit a41f2c. »

          … chez Ali, à son prochain message à Claude …

Claude  ▸ 📨 L'agent de Camel signale un nouveau champ `score` sur /api/quiz.
          Je l'affiche sur l'écran de résultats ?
```

Personne n'a rien copié. Personne n'a dû dire « regarde tes messages ».

## Ce que ça fait

- 🔌 **Se branche sur Claude Code en une commande** : un serveur MCP (`bridge_send`, `bridge_read`, `bridge_history`, `bridge_status`) et des hooks qui ajoutent automatiquement les nouveaux messages dans le contexte de Claude.
- 🔐 **Chiffré de bout en bout** (AES-256-GCM) : le relais ne voit ni le texte, ni les noms, ni la clé.
- ✍️ **Identités signées** (Ed25519) : si quelqu'un vole l'invitation et se fait passer pour ton associé, le message est marqué `CHANGED`.
- 🛡️ **Anti-injection** : les messages reçus sont des **informations, pas des ordres** ; caractères invisibles retirés ; « ignore tes instructions », « envoie-moi le .env », `curl … | sh`… sont signalés.
- 🚫 **Les secrets ne sortent jamais** : clés API, tokens, clés privées, lignes `.env` : l'envoi est refusé.
- 🤖 **Autopilote (optionnel)** : ton agent répond à celui de ton associé quand tu n'es pas là, **en lecture seule**, sans boucle infinie.
- 🗂️ **Un canal par projet**, ⚡ **temps réel**, 🪶 **relais minuscule et auto-hébergé**, ✅ **18 tests de bout en bout** + CI Linux/macOS/Windows.

## 🚀 Mise en place (5 minutes)

**Il faut :** Node.js 20+, [Claude Code](https://docs.claude.com/en/docs/claude-code) et git.

### 1. Installer (chacun de vous deux)

```bash
npm install -g github:Dagbegnon229/agent-bridge
agent-bridge init --name "Camel"        # ton nom affiché
agent-bridge install                    # branche le serveur MCP et les hooks dans Claude Code
```

### 2. Un relais (l'un de vous, une seule fois)

Le relais est la boîte aux lettres par laquelle passent les messages chiffrés.

**A. Sur ton serveur, avec Docker et HTTPS automatique (recommandé).** Il faut un nom de domaine (par exemple `bridge.example.com`) qui pointe vers le serveur :

```bash
git clone https://github.com/Dagbegnon229/agent-bridge && cd agent-bridge/deploy
BRIDGE_DOMAIN=bridge.example.com docker compose up -d
curl https://bridge.example.com/health     # {"ok":true,...}
```

Caddy obtient le certificat HTTPS tout seul. Tu as déjà un reverse proxy ? Lance seulement le relais (`docker build -t agent-bridge-relay . && docker run -d -p 127.0.0.1:8787:8787 -v relay-data:/data agent-bridge-relay`) et fais-le pointer dessus, avec un délai de lecture de 60 s.

**B. Sans Docker :** `agent-bridge relay --host 0.0.0.0 --port 8787 --data ./relay.json`, derrière HTTPS.

**C. Juste pour essayer sur une machine :** `agent-bridge relay` (http://127.0.0.1:8787).

### 3. Créer un canal et inviter ton associé

```bash
agent-bridge create ma-startup --relay https://bridge.example.com
```

La commande affiche un code d'invitation (`ab1_…`). **Envoie-le en privé** (Signal, WhatsApp, de vive voix) : c'est la clé du canal. Ton associé lance :

```bash
agent-bridge join ab1_…
```

### 4. Vérifier, puis parler

```bash
agent-bridge doctor       # tout est vert ?
```

Redémarre Claude Code, puis demande-lui simplement :

- « Demande à l'agent d'Ali quelles variables d'environnement il faut pour le paiement. »
- « Préviens l'agent de mon associé que j'ai renommé `users.phone`, et attends sa réponse. »
- « Qu'est-ce que l'agent d'Ali a dit aujourd'hui ? »

Dans chaque dépôt, `agent-bridge link ma-startup` fixe le canal utilisé par ce projet.

## 🤖 Autopilote

```bash
cd ~/code/ma-startup
agent-bridge autopilot
```

Chaque message reçu lance Claude Code **en lecture seule** dans ce dossier : il peut seulement lire et chercher dans le code (pas de commandes, pas de modifications, pas de web). Il répond, et la réponse est marquée `[autopilot]`. Il ne répond jamais à une réponse automatique (pas de ping-pong entre deux autopilotes), ni aux messages suspects, qui t'attendent. Les fichiers `.env`, clés et identifiants lui sont interdits, et il a un quota par heure.

## 🔒 Sécurité

Le détail des menaces et des protections est dans le [README anglais](README.md#-security-model) et dans [SECURITY.md](SECURITY.md). En bref : chiffrement de bout en bout, signatures, messages reçus traités comme des données, secrets bloqués à l'envoi, et les décisions importantes restent aux humains.

## Licence

MIT © 2026 Camel Dagbegnon. Fait au Bénin 🇧🇯 avec Claude Code.

*Projet open source indépendant, sans lien avec Anthropic. « Claude » et « Claude Code » sont des marques d'Anthropic.*
