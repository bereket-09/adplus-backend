# AdPlus on Kubernetes (Kafka-enabled)

Starter manifests for the Kafka-enabled topology. See
[`../../docs/KAFKA_DESIGN.md`](../../docs/KAFKA_DESIGN.md) §5d for the full design.

## Order of apply

```bash
# 0. Namespace + Strimzi operator
kubectl create namespace adplus
kubectl apply -f 'https://strimzi.io/install/latest?namespace=adplus' -n adplus

# 1. Kafka cluster (KRaft, 3 brokers, RF=3)
kubectl apply -f 10-kafka-strimzi.yaml
kubectl wait kafka/adplus -n adplus --for=condition=Ready --timeout=600s

# 2. Topics
kubectl apply -f 20-kafka-topics.yaml

# 3. App: edit image + secrets first, then apply
#    - set REGISTRY/adplus-backend:latest to your image
#    - fill MONGO_URI / JWT_SECRET / SUPABASE_* in the Secret
kubectl apply -f 30-app.yaml

# 4. (optional) Autoscale workers on consumer lag — needs KEDA installed
kubectl apply -f 40-keda-scaledobject.yaml
```

## What runs

| Workload | Role | Kafka flag |
|---|---|---|
| `adplus-api` (Deployment, 3x) | HTTP producers | `KAFKA_ENABLED=true`, `WORKERS_ENABLED=false` |
| `adplus-workers` (Deployment, 1–12x via KEDA) | consumers | `KAFKA_ENABLED=true`, `WORKERS_ENABLED=true` |
| `adplus` (Strimzi Kafka) | 3 KRaft broker+controller nodes | — |

## Turning Kafka off on K8s

Set `KAFKA_ENABLED=false` in the `adplus-config` ConfigMap, restart `adplus-api`,
and scale `adplus-workers` to 0. The API reverts to fully synchronous processing;
the Kafka cluster can then be torn down independently.
