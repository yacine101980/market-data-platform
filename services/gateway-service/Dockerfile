FROM node:24-alpine AS front
WORKDIR /ui
COPY ui/package*.json ./
RUN npm ci --no-audit --no-fund
COPY ui/ ./
RUN VITE_MARKET_GATEWAY=1 npm run build

FROM node:24-alpine
WORKDIR /app
COPY services/gateway-service/package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY services/shared ./shared
COPY services/gateway-service/src ./src
COPY --from=front /ui/dist ./public
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
