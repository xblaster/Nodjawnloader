# Nodjawnloader 2.0

Téléchargeur proxy-streamer (Node 22, Express, Socket.IO), en ligne sur `ninja.lo2k.net`.

Respectez les règles de sécurité de votre fournisseur ou de votre entreprise.

## Provenance de ce code

Le 2026-12-17, ce contenu a été récupéré du conteneur en production
(`xblaster/nodjawnloader:20261014-5cbee1d`) : les sources de la version 2 étaient introuvables.

- `server/`, `package.json`, `pnpm-lock.yaml` : identiques à la production.
- `dist/` : interface **compilée**. Ses sources (Vite, Tailwind) et les tests manquent, donc les scripts
  `dev`, `build`, `preview` et `test` de `package.json` ne fonctionnent pas.
- `Dockerfile` : reconstruit depuis l'historique de l'image.

L'ancienne application (2013-2018) reste dans l'historique git, jusqu'au commit `7ad46e1`.

## Lancer

```sh
pnpm install --prod
pnpm start   # http://localhost:3033, santé : /api/health
```
