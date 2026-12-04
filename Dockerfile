# SwarmOS — single Node service: compiled React app + API + Socket.IO on one origin.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/compute/package.json packages/compute/
COPY packages/ens/package.json packages/ens/
COPY packages/tachi/package.json packages/tachi/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build --workspace apps/web
ENV NODE_ENV=production
EXPOSE 8787
# Railway injects PORT; server listens on it (default 8787).
CMD ["node", "--import", "tsx", "apps/server/src/index.ts"]
