FROM node:24-alpine
WORKDIR /app
COPY auth-service/package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY auth-service/src ./src
COPY shared ./shared
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["npm", "start"]
