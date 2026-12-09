# Builds the browser app and serves it as static files. No keys, no server code: the page talks to the public Aevum RPC.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.web.json ./
COPY src ./src
COPY web ./web
RUN npm run build:web

FROM nginx:1.27-alpine
COPY --from=build /app/web/index.html /usr/share/nginx/html/index.html
COPY --from=build /app/web/app.js /usr/share/nginx/html/app.js
EXPOSE 80
