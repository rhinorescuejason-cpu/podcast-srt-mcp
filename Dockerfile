FROM node:22-alpine

LABEL io.modelcontextprotocol.server.name="io.github.rhinorescuejason-cpu/podcast-srt-mcp"
LABEL org.opencontainers.image.source="https://github.com/rhinorescuejason-cpu/podcast-srt-mcp"
LABEL org.opencontainers.image.description="Zero-dependency local MCP server for podcast & SRT/VTT/ASS subtitle post-production and -16/-14 LUFS mastering"
LABEL org.opencontainers.image.licenses="MIT"

RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src

ENTRYPOINT ["node", "/app/bin/podcast-srt-mcp.mjs", "--mcp"]
