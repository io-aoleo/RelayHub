FROM relayhub-node:24.24.0
USER root
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --maxsockets=5 --fetch-retries=2 && npm cache clean --force
COPY *.ts bridge.mjs init-admin.mjs register-dns.mjs ./
COPY dist ./dist
USER 10001:10001
CMD ["node","server.ts"]
