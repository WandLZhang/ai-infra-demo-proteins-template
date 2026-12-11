# Demo Talk Track — GPS Summit Cut

> Condensed main-stage version, deployed to **hpc-protein-summit-demo.web.app** (fronted by `protein-demo-summit` with IAP). Each slide's info box is in its collapsed `<details>` block below; 100% of slide text lives inline here. After editing any panel, run `node scripts/sync-talk-track.mjs` to update `src/App.tsx`.
>
> Press **Enter** to advance:
> `home → dispatching → catalog → pd1 → img → catalog2 → catalog4 → md1 → tpu1 → tpu3 → models1`

---

## 1. HPC Cloud Burst  *(slide: `home`)*

As you can imagine, Google has its own custom silicon, network, and datacenters — attributes which make bursting HPC to Google worth a closer look, as Gartner already did. Here is their latest report. (Click open https://www.gartner.com/doc/reprints?id=1-2NMT0142&ct=260630&st=sb)

On the screen is a simulated on-prem Slurm cluster that will burst out into the cloud when I press Enter. Here is the actual VM (click VM). This will launch six protein-folding jobs across TPU and GPU, to whichever region has capacity.

<details><summary>(i) panel: AI Infrastructure Initiative</summary>
<!-- slide: `home` -->

Google designs its own silicon, network transport, and datacenter hardware — attributes that make bursting to Google [worth a closer look](https://www.gartner.com/doc/reprints?id=1-2NMT0142&ct=260630&st=sb).

On screen is an on-prem Slurm login node: press Enter and `sbatch predict.sh --model=all --target=both --protein=brca1 --requeue --partition=tpu,gpu` bursts six inference jobs across both TPU and GPU partitions to whichever cloud regions have capacity.

</details>

---

## 2. Multi-Region Burst  *(slide: `dispatching` / `running`)*

Now researchers keep their same identity using [Managed AD](https://cloud.google.com/managed-microsoft-ad/docs/overview) to bridge their on-prem login into the cloud. And capacity takes care of itself: if a zone can't grab a node, Slurm waits and retries in the next region — you'll see the jobs move across west, central and east regions on their own. (Click VM) Here you see these VMs are in a different environment than the one on prem but it's still technically the same slurm cluster.

<details><summary>(i) panel: Multi-Region Burst</summary>
<!-- slide: `dispatching` / `running` -->

[Managed AD](https://cloud.google.com/managed-microsoft-ad/docs/overview) bridges researchers' on-prem UID/GID into the cloud, so they log in with the same identity they use today. It's one Slurm, one identity, one `/data` — researchers submit `sbatch` exactly as they do on-prem, and Cloud Storage FUSE mounts the same paths.

And capacity takes care of itself: if a zone can't grab a node, Slurm's `--requeue` waits and retries in the next region — you'll see the jobs move across west, central, and east regions on their own.

</details>

---

## 3. Research Applications Catalog  *(slide: `catalog`)*

(Open info box)

Every research institution runs hundreds of software titles. Here we sort them into three shapes — **independent GPU jobs, data-anchored bursting, and tightly-coupled simulation** — ordered from quickest win to deepest level of HPC.

<details><summary>(i) panel: Research Applications Catalog</summary>
<!-- slide: `catalog` -->

Every research institution runs hundreds of software titles across its clusters. We sort them into three workload shapes, ordered from quickest cloud win to deepest HPC:

- **Independent GPU Jobs**
- **Data-Anchored Burst**
- **Tightly-Coupled Simulation**

</details>

---

## 4. Independent GPU Jobs  *(slide: `pd1`)*

This current demo shows the easy independent GPU genre of jobs. AlphaFold, ESMFold, and Boltz-2 each run on a single GPU and TPU and fan out in parallel. Only on Google can our [Hyperdisk ML](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/persistent-volumes/hyperdisk-ml) storage serve the weights up to 2,500 nodes, GPUs start in 2 minutes not 15, and a single [GKE](https://cloud.google.com/blog/products/containers-kubernetes/whats-new-in-gke-at-next26) control plane run one million chips.

<details><summary>(i) panel: Independent GPU Jobs</summary>
<!-- slide: `pd1` -->

Single-node, single-GPU jobs that fan out embarrassingly parallel — the live demo runs this shape: AlphaFold, ESMFold, and Boltz-2, each on a single GPU or TPU.

- [**Hyperdisk ML**](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/persistent-volumes/hyperdisk-ml) serves weights from one volume to **2,500 instances at 1.2 TiB/s**.
- [**BoltVMs**](https://cloud.google.com/kubernetes-engine/docs/concepts/fast-starting-nodes) cut H100 cold-start from **15 minutes to 2**.
- [**Image Streaming**](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/image-streaming) starts a workload in seconds even on a 60 GB container.
- [**Pod Snapshots**](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/pod-snapshots) restore a 70B model **80% faster** than a cold AWS EKS/AKS pod.
- A single [**GKE**](https://cloud.google.com/blog/products/containers-kubernetes/whats-new-in-gke-at-next26) control plane manages **a million chips** across 256,000 nodes.

</details>

---

## 5. Independent GPU Jobs: Fractional & Serverless  *(slide: `img`)*

Inference is a huge topic now, and not every researcher needs a full H100. Only on Google can you split up the [RTX PRO 6000 GPUs](https://docs.cloud.google.com/compute/docs/accelerator-optimized-machines#g4-series) so one researcher gets 4 chips while another gets 2 — and a job can even run serverless, with a GPU, on [Cloud Run](https://cloud.google.com/run/docs/configuring/services/gpu). AWS Lambda and App Runner still have no GPU at all.

(close box)

<details><summary>(i) panel: Independent GPU Jobs: Fractional & Serverless</summary>
<!-- slide: `img` -->

Not every model needs a full GPU node. [Fractional GPUs](https://docs.cloud.google.com/compute/docs/accelerator-optimized-machines#g4-series) carve up an NVIDIA RTX PRO 6000 Blackwell into **1/8, 1/4, or 1/2 slices via vGPU**.

[Serverless Cloud Run with GPUs](https://cloud.google.com/run/docs/configuring/services/gpu) serves a fine-tuned model as a managed endpoint. **L4 (24 GB) or RTX PRO 6000 Blackwell (96 GB), 5-second cold start, scale-to-zero, per-second billing**. AWS Lambda has no GPU support. AWS App Runner has no GPU support. [Azure Container Apps Serverless GPU](https://learn.microsoft.com/en-us/azure/container-apps/gpu-serverless-overview) caps at A100 80 GB.

</details>

---

## 6. Data-Anchored Burst: Storage  *(slide: `catalog2`)*

Now the next workload shape at medium difficulty is where you have huge datasets, but they're static, like cryo-EM. Only Google has [multi-region buckets](https://cloud.google.com/storage/docs/cloud-storage-fuse/overview), so nodes across different regions can share one namespace in the same bucket — so no copies to manage.

<details><summary>(i) panel: Data-Anchored Burst: Storage</summary>
<!-- slide: `catalog2` -->

Input datasets are large — hundreds of GB per session — but static per experiment, which makes this an ideal burst profile.

Only Google has multi-region buckets: compute nodes in every burst region mount the same `/data/` paths via [Cloud Storage FUSE](https://cloud.google.com/storage/docs/cloud-storage-fuse/overview) — one shared namespace everywhere, read anywhere and write results back.

</details>

---

## 7. Data-Anchored Burst: vs AWS & Azure  *(slide: `catalog4`)*

(open box)

S3 and Azure Blobs have no multi-region buckets — and no [Rapid Cache](https://docs.cloud.google.com/storage/docs/rapid/rapid-cache), no [Rapid Bucket](https://docs.cloud.google.com/storage/docs/rapid/rapid-bucket), which are extremely fast ways to save checkpoints and serve weights. Our storage is uniquely suited in the market for AI infrastructure workloads.

<details><summary>(i) panel: Data-Anchored Burst: vs AWS & Azure</summary>
<!-- slide: `catalog4` -->

**AWS S3** and **Azure Blob** have no multi-region buckets — and no equivalent to [Rapid Cache](https://docs.cloud.google.com/storage/docs/rapid/rapid-cache) or [Rapid Bucket](https://docs.cloud.google.com/storage/docs/rapid/rapid-bucket) at any tier. Our storage is uniquely suited in the market for AI infrastructure workloads.

</details>

---

## 8. Tightly-Coupled Simulation  *(slide: `md1`)*

Finally, the deepest workload is tightly-coupled MPI — molecular dynamics, fluid dynamics. Our [Managed Lustre](https://docs.cloud.google.com/managed-lustre/docs/overview) is far and away the fastest — 5x to 20× faster than our competitors. And Google can manage these jobs by [placing ranks on the same rack](https://docs.cloud.google.com/cluster-director/docs/orchestration), [predicting when a node will fail 5 hours early](https://docs.cloud.google.com/ai-hypercomputer/docs/workloads/enable-node-health-prediction), and using [optical circuit switching](https://cloud.google.com/blog/products/networking/introducing-virgo-megascale-data-center-fabric) to reroute around a dead chip mid-run without restarting.

<details><summary>(i) panel: Tightly-Coupled Simulation</summary>
<!-- slide: `md1` -->

Tightly-coupled MPI simulation — molecular dynamics, CFD, and finite-element multiphysics. Multi-node, latency-sensitive, anchored in one region.

The hot scratch tier is [Managed Lustre](https://docs.cloud.google.com/managed-lustre/docs/overview) with full POSIX at **10 TB/s** — 5 to 20× faster than AWS FSx for Lustre or Azure Managed Lustre. And Google keeps these runs alive:

- [**Cluster Director**](https://docs.cloud.google.com/cluster-director/docs/orchestration) — topology-aware Slurm that colocates ranks on the same rack.
- [**Node Health Prediction**](https://docs.cloud.google.com/ai-hypercomputer/docs/workloads/enable-node-health-prediction) — drains a degrading node up to 5 hours before it fails.
- [**Optical Circuit Switching**](https://cloud.google.com/blog/products/networking/introducing-virgo-megascale-data-center-fabric) — reroutes around a dead chip mid-job, no restart.

</details>

---

## 9. TPUs  *(slide: `tpu1`)*

Moving past GPUs, about 90% of [gen-AI unicorns run on Google](https://cloud.google.com/ai-infrastructure) — and a major reason is the TPU differentiator. [Anthropic](https://www.anthropic.com/news/expanding-our-use-of-google-cloud-tpus-and-services) runs Claude on up to a million chips, and OpenAI serves ChatGPT inference on TPU. The economics are structural: TPUs run 30 to 40% cheaper than the top NVIDIA chips ([SemiAnalysis](https://newsletter.semianalysis.com/p/tpuv7-google-takes-a-swing-at-the)), at higher utilization, on 42% less power per rack.

(point out our outputs)

<details><summary>(i) panel: TPUs</summary>
<!-- slide: `tpu1` -->

About 90% of [gen-AI unicorns run on Google Cloud](https://cloud.google.com/ai-infrastructure) — and organizations that run AI at scale use TPU:

- [**Anthropic**](https://www.anthropic.com/news/expanding-our-use-of-google-cloud-tpus-and-services) — up to 1 million TPU chips for Claude.
- [**OpenAI**](https://www.networkworld.com/article/4015386/openai-tests-google-tpus-amid-rising-inference-cost-concerns.html) — production ChatGPT inference on TPU, ~20–40% cheaper than equivalent GPU inference.
- [**Apple**](https://machinelearning.apple.com/research/introducing-apple-foundation-models) — trained Apple Foundation Models on 8,192 TPUv4 chips at 52% MFU.
- [**Meta**](https://siliconangle.com/2026/02/26/google-meta-reportedly-strike-new-multibillion-dollar-ai-chip-deal/) — multi-billion-dollar TPU lease (Feb 2026) for Llama training.
- [**Recursion**](https://cloud.google.com/customers/recursion) — drug discovery on TPU at scale.

The economics are structural: TPU TCO is **30–41% below** NVIDIA GB200/GB300 ([SemiAnalysis](https://newsletter.semianalysis.com/p/tpuv7-google-takes-a-swing-at-the)), at higher utilization (40% vs 30% MFU), on **42% less power** per rack.

</details>

---

## 10. TorchTPU: ESMFold in 5 Lines  *(slide: `tpu3`)*

And researchers don't have to change their stack — [TorchTPU](https://developers.googleblog.com/torchtpu-running-pytorch-natively-on-tpus-at-google-scale/) runs PyTorch natively on TPU. The diff between our GPU and TPU backends for ESMFold is just **five lines of code**.

<details><summary>(i) panel: PyTorch on TPU: ESMFold in 5 Lines</summary>
<!-- slide: `tpu3` -->

Researchers are familiar with PyTorch; historically TPU required JAX. [TorchTPU](https://developers.googleblog.com/torchtpu-running-pytorch-natively-on-tpus-at-google-scale/) runs PyTorch natively on TPU, and runs 70% of Hugging Face models with zero code changes. In this demo, the diff between our [GPU backend](https://github.com/WandLZhang/ai-infra-demo-proteins/blob/main/backends/esmfold-gpu/predict.py) and [TPU backend](https://github.com/WandLZhang/ai-infra-demo-proteins/blob/main/backends/esmfold-tpu/predict.py) for ESMFold is just **five lines**:

```python
import torch
import torch_xla                              # NEW
torch_xla.experimental.eager_mode(True)       # NEW
import torch_xla.core.xla_model as xm         # NEW

device = xm.xla_device()                      # CHANGED (was "cuda")
model = EsmForProteinFolding.from_pretrained(_MODEL_ID).to(device)
with torch.no_grad():
    output = model(**inputs)
xm.mark_step()                                # NEW
```

</details>

---

## 11. AI Models Only Google Has  *(slide: `models1`)*

(Point out inference output)

The proof of Google's infrastructure effectiveness is our frontier research. Alphabet is **#5 in the world** for research output, ahead of every other tech company: **AlphaFold, the 2024 Nobel Prize in Chemistry, used by 3 million researchers** — plus AlphaGenome, AlphaEvolve, Co-Scientist and many more. Google invented the mediums the whole industry runs on — **the Transformer, TensorFlow, Kubernetes, and JAX**. Through Public Sector fixed-price subscriptions [**PSSA**](https://cloud.google.com/edu/researchers) and incentives in our **GPAR** program, you all can have **both halves of the stack, the infrastructure and the science, from one place**.

<details><summary>(i) panel: AI Models Only Google Has</summary>
<!-- slide: `models1` -->

In the [Nature Index 2026 corporate research rankings](https://www.nature.com/nature-index/research-leaders/2026/institution/corporate/all/global), **Alphabet is #5 globally**, ahead of every other tech company. **Microsoft is #26. Amazon is #55.** Google publishes **300+ health publications a year, 15+ in JAMA, 50+ in Nature**.

**Science model catalog:**

- [**AlphaFold**](https://deepmind.google/technologies/alphafold/) — Nobel Prize in Chemistry 2024 (John Jumper). [Used by 3 million researchers across 190+ countries as of Q1 2026](https://deepmind.google/blog/alphafold-five-years-of-impact/), the most-cited tool in life-science AI history.
- [**AlphaGenome**](https://deepmind.google/science/alphagenome/) — predicts 5,930 human genome tracks across diverse cell types and 11 output modalities. Cracks the 98% of non-coding DNA that no prior model could meaningfully interpret.
- [**AI Co-Scientist**](https://research.google/blog/accelerating-scientific-breakthroughs-with-an-ai-co-scientist/) — proposed the same antimicrobial-resistance hypothesis Prof. José Penadés' Imperial College lab had reached through a decade of bench work — in hours, not years, which Stanford's Gary Peltz, who used it to identify the cancer drug Vorinostat as a liver-fibrosis candidate, [called *"consulting the oracle of Delphi"*](https://www.technologyreview.com/2026/05/22/1137813/google-i-o-showed-how-the-path-for-ai-science-is-shifting/) ([*Cell*, Sep 2025](https://www.cell.com/cell/fulltext/S0092-8674(25)00973-0); [*Advanced Science*, Sep 2025](https://advanced.onlinelibrary.wiley.com/doi/10.1002/advs.202508751)).
- [**ERA (Empirical Research Assistance)**](https://blog.google/innovation-and-ai/technology/research/gemini-for-science-io-2026/) — beat the CDC's own COVID-19 hospitalization forecasting ensemble in head-to-head benchmarks ([*Nature*, May 2026](https://www.nature.com/articles/s41586-026-10658-6)).
- [**AlphaEvolve**](https://deepmind.google/blog/alphaevolve-a-gemini-powered-coding-agent-for-designing-advanced-algorithms/) — agentic research engine that generates and scores thousands of algorithm variations in parallel. Manufacturing companies are using it in production to accelerate supply-chain decisions across global networks.
- [**WeatherNext**](https://deepmind.google/science/weathernext/) — highlighted in I/O keynote as providing advance landfall warning for Hurricane Melissa to Jamaica that likely saved lives.
- [**DeepVariant**](https://github.com/google/deepvariant), [**TxGemma-9B**](https://developers.google.com/health-ai-developer-foundations/txgemma/model-card), [**MedSigLIP**](https://developers.google.com/health-ai-developer-foundations/medsiglip/model-card), [**AlphaEarth Foundations**](https://deepmind.google/blog/alphaearth-foundations-helps-map-our-planet-in-unprecedented-detail/), and many more — variant calling, therapeutic LLM, medical multimodal, environmental sensing.

Google invented the substrate the whole industry runs on — the [Transformer](https://arxiv.org/abs/1706.03762), [TensorFlow](https://www.tensorflow.org/), [Kubernetes](https://kubernetes.io/), and [JAX](https://jax.readthedocs.io/) — so you get both halves of the stack, the infrastructure and the science, from one place. And it's bought the way public research is funded: fixed-price [PSSA](https://cloud.google.com/edu/researchers) with incentives through GPAR.

</details>
