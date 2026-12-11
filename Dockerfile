FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production

COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

COPY server.mjs ./
COPY server ./server
COPY dist ./dist

EXPOSE 8080
CMD ["node", "server.mjs"]
