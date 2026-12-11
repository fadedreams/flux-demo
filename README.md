# Flux + kind + Node.js: continuous delivery, step by step

## The idea

Without Flux, you (or CI) run `kubectl apply` to deploy.
With Flux, you only `git push`. Flux runs inside the cluster, reads your repo, and makes the cluster match it.

    you --git push--> GitHub <--pulls-- Flux (inside kind) --applies--> your app

Two Flux objects do the work:

| Object | Question it answers |
|---|---|
| `GitRepository` | Which repo and branch do I watch? |
| `Kustomization` | Which folder in it do I apply, and how often? |

## 0. Install the tools

You need a running Docker, a GitHub account, git, kind, kubectl and the Flux CLI.

macOS (Homebrew):

```bash
brew install kind kubectl fluxcd/tap/flux
```

Linux: install kind (https://kind.sigs.k8s.io/docs/user/quick-start/) and kubectl (https://kubernetes.io/docs/tasks/tools/), then:

```bash
curl -s https://fluxcd.io/install.sh | sudo bash
```

On Windows, use WSL2 and follow the Linux steps.

## 1. Create the cluster

The port mapping lets you open the app at `localhost:8080`.

```bash
cat > kind.yaml <<'YAML'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    extraPortMappings:
      - containerPort: 30080
        hostPort: 8080
YAML

kind create cluster --name flux-demo --config kind.yaml
flux check --pre
```

## 2. Install Flux and connect it to GitHub

Create a classic personal access token with the `repo` scope (GitHub > Settings > Developer settings).

```bash
export GITHUB_USER=<your-username>
export GITHUB_TOKEN=<your-token>

flux bootstrap github \
  --owner=$GITHUB_USER \
  --repository=flux-demo \
  --branch=main \
  --path=clusters/dev \
  --personal
```

This one command:
1. creates a private repo `flux-demo` on your account,
2. installs the Flux controllers in the cluster,
3. commits Flux's own config to `clusters/dev/flux-system/`,
4. tells Flux to watch that repo.

Check it, then clone the repo (if git asks for a password, paste the token):

```bash
kubectl get pods -n flux-system
git clone https://github.com/$GITHUB_USER/flux-demo.git
cd flux-demo
```

## 3. Write the Node.js app

```bash
mkdir app deploy

cat > app/server.js <<'JS'
const http = require('http');
const version = process.env.APP_VERSION || 'dev';

const server = http.createServer((req, res) => {
  res.end(`Hello from version ${version}\n`);
});

server.listen(3000, () => console.log(`listening on 3000, version ${version}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
JS

cat > app/Dockerfile <<'DOCKER'
FROM node:24-alpine
WORKDIR /app
COPY server.js .
ARG VERSION=dev
ENV APP_VERSION=$VERSION
USER node
CMD ["node", "server.js"]
DOCKER
```

Build the image and copy it into kind (so you don't need an image registry):

```bash
docker build -t demo-app:1.0.0 --build-arg VERSION=1.0.0 app
kind load docker-image demo-app:1.0.0 --name flux-demo
```

## 4. Describe the deployment, and tell Flux about it

`deploy/` says what should run:

```bash
cat > deploy/app.yaml <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: demo-app
spec:
  replicas: 2
  selector:
    matchLabels: { app: demo-app }
  template:
    metadata:
      labels: { app: demo-app }
    spec:
      containers:
        - name: demo-app
          image: demo-app:1.0.0
          ports:
            - containerPort: 3000
          readinessProbe:
            httpGet: { path: /, port: 3000 }
---
apiVersion: v1
kind: Service
metadata:
  name: demo-app
spec:
  type: NodePort
  selector: { app: demo-app }
  ports:
    - port: 3000
      targetPort: 3000
      nodePort: 30080
YAML
```

`clusters/dev/` tells Flux to apply that folder. The `GitRepository` named `flux-system` was already made by bootstrap, so you only add a `Kustomization`:

```bash
cat > clusters/dev/demo-app.yaml <<'YAML'
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: demo-app
  namespace: flux-system
spec:
  interval: 1m
  sourceRef:
    kind: GitRepository
    name: flux-system
  path: ./deploy
  targetNamespace: default
  prune: true      # delete from the cluster what you delete from git
  wait: true       # report Ready only when the pods are healthy
  timeout: 2m
YAML
```

**Deploy by pushing.** Note that you never run `kubectl apply`.

```bash
git add .
git commit -m "Add demo app 1.0.0"
git push

flux get kustomizations --watch    # Ctrl+C once demo-app is Ready
curl localhost:8080                # Hello from version 1.0.0
```

## 5. Ship a new version (this is the continuous delivery part)

In a second terminal, leave this running:

```bash
while true; do curl -s localhost:8080; sleep 1; done
```

In the first terminal:

```bash
# change the code
sed -i.bak 's/Hello from/Hi again from/' app/server.js && rm app/server.js.bak

# build the new image
docker build -t demo-app:2.0.0 --build-arg VERSION=2.0.0 app
kind load docker-image demo-app:2.0.0 --name flux-demo

# release it: change the tag in git
sed -i.bak 's/demo-app:1.0.0/demo-app:2.0.0/' deploy/app.yaml && rm deploy/app.yaml.bak
git commit -am "Release 2.0.0"
git push
```

Within about a minute the second terminal switches to `Hi again from version 2.0.0`.
To skip the wait: `flux reconcile kustomization demo-app --with-source`

## 6. Roll back

```bash
git revert --no-edit HEAD
git push
```

Flux puts 1.0.0 back. Your git log is now your deployment history. (The revert also restores the old line in `server.js`, since it was in the same commit.)

## 7. Watch Flux undo manual changes

```bash
kubectl scale deployment demo-app --replicas=5
flux reconcile kustomization demo-app
kubectl get deployment demo-app     # back to 2 replicas
```

Git wins. To change the replica count, edit `deploy/app.yaml` and push.

## If something is stuck

```bash
flux get all                         # what is Ready, and the error if not
flux logs --level=error
kubectl get pods
kubectl describe pod -l app=demo-app
```

`ImagePullBackOff` usually means you skipped `kind load docker-image` for that tag.

## Clean up

```bash
kind delete cluster --name flux-demo
```

Then delete the `flux-demo` repo on GitHub and revoke the token.

## How a real team differs

Here you built the image and edited the tag by hand. Usually:

1. CI (for example GitHub Actions) tests the code, builds the image and pushes it to a registry.
2. The tag in git is updated by a pull request, or by Flux's image automation controllers: https://fluxcd.io/flux/guides/image-update/
3. Flux deploys it, as you saw above.

CI builds; Flux delivers. CI never needs access to the cluster.
