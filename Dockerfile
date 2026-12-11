FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    OMEXI_DATA_DIR=/data

WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

COPY server/src/ ./src/
COPY frontend/ ../frontend/

EXPOSE 3000
CMD ["node", "src/index.js"]
