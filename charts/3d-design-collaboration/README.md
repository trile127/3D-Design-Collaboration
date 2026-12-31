# Run 3D-Design-Collaboration on Kubernetes

This guide creates a local test cluster called `studio-lab`. Use it to test that scenes survive a restart. If you only want to edit a scene, [start with Docker Compose](../../README.md).

## 1. Check your tools

Open a terminal in the project folder that contains `compose.yaml`. Start Docker. Run these commands to check that you have each tool.

~~~sh
docker version
kubectl version --client
kind version
helm version
~~~

Docker builds the app. Kind runs a small Kubernetes cluster on your computer. Helm installs the app in that cluster. Use kubectl to check it.

## 2. Create a separate test cluster

Keep this terminal open. The setting below tells kubectl to use the test cluster. If you open a second terminal, repeat the first line there. Keep the configuration file private.

**PowerShell**

~~~powershell
$env:KUBECONFIG = "$PWD\.studio-kubeconfig"
kind create cluster --name studio-lab --kubeconfig "$env:KUBECONFIG" --wait 120s
~~~

**macOS or Linux**

~~~sh
export KUBECONFIG="$PWD/.studio-kubeconfig"
kind create cluster --name studio-lab --kubeconfig "$KUBECONFIG" --wait 120s
~~~

Check which cluster you are using.

~~~sh
kubectl config current-context
kubectl get nodes
~~~

Continue when the context is `kind-studio-lab` and the node shows `Ready`.

## 3. Copy the app into the cluster

~~~sh
docker compose build rooms python queue renderer
kind load docker-image 3d-design-collaboration:0.7.0 studio-python:0.7.0 studio-queue:0.7.0 studio-renderer:0.7.0 --name studio-lab
~~~

If Kind cannot load the image directly, try a file. The example uses an AMD64 computer. Use `linux/arm64` for an ARM image and cluster.

~~~sh
docker image save --platform linux/amd64 -o 3d-design-collaboration.tar 3d-design-collaboration:0.7.0 studio-python:0.7.0 studio-queue:0.7.0 studio-renderer:0.7.0
kind load image-archive 3d-design-collaboration.tar --name studio-lab
~~~

The cluster also needs to download SurrealDB and BusyBox.

## 4. Install the app

Helm calls an installed copy a release. This example names it `demo` and puts it in a namespace called `studio`.

~~~sh
helm lint ./charts/3d-design-collaboration --strict
helm upgrade --install demo ./charts/3d-design-collaboration --namespace studio --create-namespace --wait --timeout 5m
kubectl -n studio get pods,svc,pvc
helm test demo -n studio
~~~

Check that the pods are running, both storage claims show `Bound` and the Helm test passes. Then connect local port 8788 to the gateway.

~~~sh
kubectl -n studio port-forward svc/demo-3d-design-collaboration-gateway 8788:8080
~~~

Leave the command running. Open [Blender Web](http://localhost:8788/native/?scene=beacon-point) or [the GPUI editor](http://localhost:8788/). Press Ctrl+C in the terminal to stop the connection.

## 5. Check that saved changes survive a restart

Change an object and wait for **Synced**. Save a named checkpoint. Stop the port connection. Run these commands in the test cluster. The app will be unavailable briefly.

~~~sh
kubectl -n studio rollout restart statefulset/demo-3d-design-collaboration-surreal deployment/demo-3d-design-collaboration-rooms
kubectl -n studio rollout status statefulset/demo-3d-design-collaboration-surreal --timeout=180s
kubectl -n studio rollout status deployment/demo-3d-design-collaboration-rooms --timeout=180s
helm test demo -n studio
kubectl -n studio port-forward svc/demo-3d-design-collaboration-gateway 8788:8080
~~~

Open the same scene again. Check the object and find your checkpoint in **History**.

For an automated test, use Node 24 in another terminal. Run the first command before the restart and the second after you reconnect. Both use the scene `restart-check`.

~~~sh
node tests/scene.mjs http://127.0.0.1:8788 restart-check
node tests/scene.mjs http://127.0.0.1:8788 restart-check persisted
~~~

## Verify the render workers

Open a scene through the gateway. Select **Animation & tools → Render**. Submit frames 1–5. Download each PNG once the job finishes. The two renderer pods claim frames independently. The queue stores job data on the `frames` claim. Render workers need no access to the scene database.

To check the workers with Node 24, keep the port connection open. In a second terminal, set `STUDIO_URL` to `http://127.0.0.1:8788`. On PowerShell run `$env:STUDIO_URL="http://127.0.0.1:8788"`. On macOS or Linux run `export STUDIO_URL=http://127.0.0.1:8788`.

~~~sh
node tests/workers.mjs
node tests/motion.mjs
~~~

The worker test prints the names of the pods that rendered frames. It also checks the Python worker’s limits. The motion test uses a new scene. It checks playback, reservations, merging and restoring a revision.

## Settings and upgrades

| Value | Default | Meaning |
| --- | --- | --- |
| `image.repository` and `image.tag` | `3d-design-collaboration` and `0.7.0` | One image for the gateway and rooms deployments |
| `image.pullPolicy` | `IfNotPresent` | Allows the locally loaded image |
| `gateway.replicas` | 2 | Scale stateless gateways as needed |
| `workers.renderer.replicas` | 2 | Increase the number of concurrent frames when the cluster has enough CPU and memory. |
| `workers.python.replicas` | 1 | Each pod runs one script at a time. |
| `workers.queue.size` | 3Gi | Volume for the queue and temporary PNG files. |
| `workers.queue.storageClass` | Empty | Uses the default storage class. Keep one queue replica. |
| `database.size` | 2Gi | Initial disk request. Plan storage before installing. |
| `database.storageClass` | Empty | Uses the cluster default. Choose a class that supports writable volumes and fsGroup. |
| `gateway.mcp.existingSecret` | Empty | Name of a separate Secret with a `token` key. An empty name disables the HTTP MCP endpoint. |
| `gateway.mcp.scene` | Empty | Optionally limit HTTP MCP to one scene ID. |
| `database.existingSecret` | Empty | Chart creates a password. Set a Secret name to supply your own `username` and `password` keys. |
| `ingress.enabled` | false | Keeps the service internal. Configure TLS, access controls and a WebSocket-capable controller before enabling. |
| `imagePullSecrets` | Empty list | References registry credentials for the app pods |

To test more gateways, stop the port connection and run the command below. Keep one room service so only one process assigns revision numbers.

~~~sh
helm upgrade demo ./charts/3d-design-collaboration -n studio --reuse-values --set gateway.replicas=3 --wait
kubectl -n studio get pods
~~~

### Optional MCP endpoint

Local agents use the existing WebSocket. For HTTP agents, store a random 64-character hex token in a private file outside the project. Leave out the final newline. Replace `/private/path/token` with the path to your file.

These commands update the test release. They allow HTTP agent calls only for `agent-lab`.

~~~sh
kubectl -n studio create secret generic studio-mcp --from-file=token=/private/path/token
helm upgrade demo ./charts/3d-design-collaboration -n studio --reuse-values --set gateway.mcp.existingSecret=studio-mcp --set gateway.mcp.scene=agent-lab --wait
kubectl -n studio port-forward svc/demo-3d-design-collaboration-gateway 8788:8080
~~~

In your MCP client, use `http://localhost:8788/mcp/agent-lab` and enter the bearer token. See the [agent guide](../../docs/agents.md). Restart the gateway pods after you change the token. The token only protects HTTP agent calls. Keep the rest of the app private.

### Upgrade from a release before 0.4

Keep the original release name, namespace, database Secret and storage. Set `nameOverride=nexus` on every upgrade if that was the original chart name. Load the new image first. Include any settings you changed.

~~~sh
helm upgrade demo ./charts/3d-design-collaboration -n nexus --set nameOverride=nexus --wait
helm test demo -n nexus
~~~

### Existing or remote clusters

Check the current cluster before installing. Replace the example image address and tag with your own.

~~~sh
helm upgrade --install demo ./charts/3d-design-collaboration -n studio --create-namespace --set image.repository=registry.example.com/team/3d-design-collaboration --set workers.python.repository=registry.example.com/team/studio-python --set workers.renderer.repository=registry.example.com/team/studio-renderer --set workers.queue.repository=registry.example.com/team/studio-queue --set image.tag=YOUR_TAG --wait
~~~

Publish all four images with the same tag before installing. Keep the worker services internal. The Python pod’s network policy allows requests from the gateway and blocks outgoing connections. It needs a network plugin that enforces network policies. The WASI runtime limits each script independently.

For automated deployments, create the database Secret first and set `database.existingSecret`. When Helm runs against a cluster it can reuse an existing password. When you render the files offline, it may generate a new password. Keep the files private.

If you use an Ingress, route only the gateway. Preserve the Host header, WebSocket upgrades and the isolation headers on `/native/`. Use HTTPS. Allow 16 MiB requests and timeouts longer than 45 seconds for exports. Put sign-in and scene access checks in front of the gateway before you offer public access.

## If a pod fails to start

~~~sh
kubectl -n studio get pods,pvc
kubectl -n studio get events --sort-by=.lastTimestamp
kubectl -n studio logs deployment/demo-3d-design-collaboration-rooms --tail=40
kubectl -n studio logs statefulset/demo-3d-design-collaboration-surreal --tail=40
~~~

| Message | What to check |
| --- | --- |
| ImagePullBackOff | Check the image name and tag. Confirm you loaded it into this cluster or that the cluster can reach the registry. |
| Pending PVC | Kubernetes is waiting for storage. Run `kubectl get storageclass` and check the claim events. |
| Waiting for SurrealDB | Check that the database is ready and can write to its volume. The Secret must match the original password. |
| Connection refused on 8788 | Restart the port connection after the gateway is ready. |

## Stop or remove the lab

Press Ctrl+C to stop local access. To remove the app, run `helm uninstall demo -n studio`. By default the database and render claims and the generated Secret remain. Keep them if you plan to reinstall. Use `--set database.existingSecret=demo-3d-design-collaboration-auth` to reuse the Secret.

**Deleting the test cluster deletes its local volumes.** When you no longer need the data, run `kind delete cluster --name studio-lab`. Close the terminal to clear the temporary cluster setting. The Docker Compose database stays separate.