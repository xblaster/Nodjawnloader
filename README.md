# Nodjawnloader 2.0

Téléchargeur proxy-streamer (Node 22, Express, Socket.IO), en ligne sur `ninja.lo2k.net`.

Respectez les règles de sécurité de votre fournisseur ou de votre entreprise.

## Provenance de ce code

Le 2026-12-17, ce contenu a été récupéré du conteneur en production
(`xblaster/nodjawnloader:20261014-5cbee1d`, dépendances corrigées depuis) : les sources de la version 2 étaient introuvables.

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

## Reproduire

Image en production, conservée sur Docker Hub :

```
xblaster/nodjawnloader@sha256:a30ceffd19c2263fae9fabf4ba6f0bc74d3b5d53cd18ecf002ce337fa818f89e
```

Reconstruire depuis ce dépôt (si l'image a disparu) :

```sh
docker build -t xblaster/nodjawnloader:<nouveau-tag> .
docker run --rm -p 3033:3033 xblaster/nodjawnloader:<nouveau-tag>   # http://localhost:3033
docker push xblaster/nodjawnloader:<nouveau-tag>
```

Déployer (Kubernetes, ingress-nginx) : mettre le tag dans `deploy/k8s/deployment.yaml`, puis

```sh
kubectl apply -f deploy/k8s/namespace.yaml
kubectl apply --dry-run=server -f deploy/k8s/
kubectl apply -f deploy/k8s/
```

DNS : `ninja.lo2k.net` pointe vers l'ingress, TLS géré par Cloudflare.
