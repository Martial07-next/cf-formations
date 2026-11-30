# CF Réseaux · Formations — consignes pour l'assistant

- Répondre en **français**. Next.js 15 (App Router, server actions) + Supabase, déployé sur Vercel depuis `main`.
- Les migrations SQL (`supabase/migration_phaseNN.sql`) sont lancées **à la main** par l'utilisateur : toujours lui dire laquelle lancer.
- Ne jamais afficher ni committer `.env.local` ; la clé Digiforma est seulement sur Vercel (`DIGIFORMA_API_TOKEN`).

## Code mode : `node tools/cm.mjs` (économie de tokens)

Utiliser ces commandes plutôt que lire des fichiers entiers ou afficher de longues sorties : elles trient, filtrent et ne renvoient qu'un résumé.

| Commande | Rôle |
|---|---|
| `find <regex> [glob] [--max N] [-i]` | lignes trouvées, groupées par fichier, tronquées |
| `files <regex> [glob]` | fichiers concernés + nombre |
| `outline <fichier>` | déclarations de haut niveau et leur ligne |
| `fn <fichier> <nom>` | le bloc d'une fonction / constante / type |
| `lines <fichier> <début> <fin>` | extrait numéroté |
| `usages <identifiant>` | fichiers qui l'utilisent |
| `tree [dossier] [profondeur]` | arborescence compacte |
| `check` | typage TypeScript (erreurs seulement) |
| `build` | build Next.js (OK ou erreurs) |
| `matthias` / `ask <question>` | tests du bot Matthias / réponse choisie |
| `status` / `diffstat` | état git court |
| `deploy [sha]` | statut du déploiement Vercel |
| `ship "<message>" [--skip-build]` | typage + Matthias + build → commit, push sur `main`, attente du déploiement |

Les tests de Matthias (`tools/matthias/questions*.cjs`) : ajouter des questions quand une réponse est ajoutée à `lib/matthias-faq*.ts`.
