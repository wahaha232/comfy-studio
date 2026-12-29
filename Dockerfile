FROM node:22-alpine AS builder
WORKDIR /app
COPY client/package*.json ./client/
RUN npm --prefix client ci
COPY client ./client
RUN npm --prefix client run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001
ENV DATA_DIR=/app/data

COPY server/package*.json ./server/
RUN npm --prefix server ci --omit=dev
COPY server ./server
COPY --from=builder /app/client/dist ./client/dist

RUN mkdir -p /app/data && chown node:node /app/data
VOLUME ["/app/data"]
EXPOSE 3001
USER node

CMD ["node", "server/src/index.js"]
