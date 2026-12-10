FROM node:22-bookworm-slim AS base

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

FROM base AS deps

COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS builder

COPY . .
RUN npx prisma generate
RUN npm run build
RUN npm prune --omit=dev

FROM deps AS migrator

COPY prisma ./prisma
CMD ["npx", "prisma", "migrate", "deploy"]

FROM base AS app

ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app /app
USER node

EXPOSE 3000
CMD ["npm", "run", "start", "--", "--hostname", "0.0.0.0"]
