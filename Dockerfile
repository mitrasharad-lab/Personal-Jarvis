FROM python:3.12-slim

WORKDIR /app
COPY pyproject.toml README.md ./
COPY jarvis ./jarvis
RUN pip install --no-cache-dir .

# Conversations, memory and goals live here: mount a persistent volume at /data.
ENV JARVIS_DB_PATH=/data/jarvis.db \
    JARVIS_HOST=0.0.0.0 \
    JARVIS_PORT=8000
VOLUME ["/data"]
EXPOSE 8000

# Refuses to start without JARVIS_PASSWORD, since this listens on a public address.
CMD ["jarvis-web"]
