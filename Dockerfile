# Reconstruit à partir de l'historique de l'image xblaster/nodjawnloader:20261014-5cbee1d.
# L'étape de build de l'interface n'y figure pas : dist/ est versionné tel quel.
FROM node:22.23.3-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3033
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile
COPY server/ ./server/
COPY dist/ ./dist/
USER node
EXPOSE 3033
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3033/api/health || exit 1
CMD ["node", "server/index.js"]
