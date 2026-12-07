# Zero-dependency Node app. Secrets (COINGECKO_API_KEY) are injected by the host, never baked in.
FROM node:24-alpine
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0 PORT=7860
EXPOSE 7860
USER node
CMD ["node", "src/server.mjs"]
