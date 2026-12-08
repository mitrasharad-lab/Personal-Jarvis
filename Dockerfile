FROM python:3.12-slim

WORKDIR /app
COPY pyproject.toml README.md ./
COPY jarvis ./jarvis
RUN pip install --no-cache-dir .

# Conversations, memory and goals live in /data: attach a persistent volume there.
# The port comes from $PORT when the host sets it (Railway does), otherwise 8000.
ENV JARVIS_DB_PATH=/data/jarvis.db \
    JARVIS_HOST=0.0.0.0 \
    PYTHONUNBUFFERED=1
EXPOSE 8000

# Refuses to start without JARVIS_PASSWORD, since this listens on a public address.
CMD ["jarvis-web"]
