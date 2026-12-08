FROM docker.io/library/python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt requirements.lock ./
RUN pip install --no-cache-dir -r requirements.txt -c requirements.lock
COPY radar radar
COPY tests tests
RUN useradd --system --uid 10001 radar \
    && install -d -m 0700 -o radar -g radar /run/radar-secrets
USER radar
EXPOSE 8000
CMD ["uvicorn", "radar.api:app", "--host", "0.0.0.0", "--port", "8000"]
