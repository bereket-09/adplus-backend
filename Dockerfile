# AdPlus backend — Node.js API + workers
FROM node:20-bookworm-slim

# ffmpeg runtime (fluent-ffmpeg uses ffmpeg-static, but system libs help)
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install deps first for better layer caching
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

# App source
COPY . .

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# Default: API + workers in one process (server.js).
# In split topologies, override the command for worker-only pods:
#   command: ["node", "src/workers/index.js"]
CMD ["node", "server.js"]
