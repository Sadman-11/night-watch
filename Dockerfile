FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY package.json ./
COPY src ./src
EXPOSE 8080
USER node
CMD ["node", "src/server.js"]
