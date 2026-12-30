# syntax=docker/dockerfile:1

# ---------- build stage ----------
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY server ./server
COPY web ./web
RUN npm run build

# ---------- runtime stage ----------
FROM node:22-alpine
# yt-dlp + ffmpeg pull audio from video links; fonts let sharp/librsvg render AI collection cover text.
RUN apk add --no-cache yt-dlp ffmpeg fontconfig font-dejavu font-noto && fc-cache -f
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/web/dist ./web/dist
COPY server ./server
COPY config.example.json ./

# songsDir is required: set USDX_SONGS_DIR (and optionally USDX_PLAYLISTS_DIR, PORT, HOST)
EXPOSE 8484
CMD ["npx", "tsx", "server/index.ts"]
