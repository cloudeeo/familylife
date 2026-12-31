# Roadmap: where FamilyLife and qvac-lab go next

FamilyLife is the project that ties three lines of work together. Each
milestone should move at least one of them forward, and every result is
measured and written down (FamilyLife's measurements here, model and SDK
measurements in [qvac-lab](https://github.com/cloudeeo/qvac-lab)).

The milestones themselves (M2 agents, M3 Health module live, M4 taxes, ...)
are in [SPEC.md](SPEC.md), section 10.

## Axis 1: use QVAC for real and give its team useful feedback

FamilyLife runs every model through `qvac serve`. A real family using it every
day finds problems that a demo does not.

- Keep every model call going through QVAC: reading, Ask, embeddings, voice,
  and the agents in M2. When a model or a feature is missing, write down the
  gap instead of quietly working around it.
- Try each new CLI and SDK release on a copy of the live configuration
  first. Report regressions with a minimal repro, as in qvac-lab's
  `SDK-FEEDBACK.md`.
- Use the QVAC features FamilyLife does not use yet, where they help: MCP
  tools for agents, the SDK's RAG next to the app's own search, the Psy models
  (BotPsy for tool routing, MedPsy for the Health module's "explain",
  TranslatePsy for documents in other languages).
- Feedback that matters most comes from use: what failed for the family, how
  long it took, what had to be worked around.

## Axis 2: what one home machine can do with open models

The home server has an RTX 3060 (12 GB) and 48 GB of RAM. The question is
how much of what cloud assistants do can run on it, and what gets in the way:
VRAM, memory bandwidth, context length.

- Keep measuring the models FamilyLife uses on its real tasks (reading,
  dates, Ask, tool calls), first run and steady state separately.
- Track which open models fit, and at what quantisation and speed, on the GPU
  and on the CPU.
- **Looped transformers** (below): a new kind of model aimed at exactly this
  limit.

### Looped transformers

A looped (recurrent-depth) model runs the same block of layers several times
for each token, instead of having many separate layers. A small model can
then compute like a deeper one while storing far fewer weights.

What is known so far, from the model cards and papers (none of it measured
here yet):

- **Open weights exist**: ByteDance's Ouro (1.4B and 2.6B, 4 loops),
  Nanbeige4.2-3B (2 loops), NVIDIA's Nemotron-Labs Dory 1.0 and 2.0 (4B, 1 to
  4 loops chosen per request; 2.0 released 22 Dec 2026 under OpenMDW-1.1).
  NVIDIA reports that Dory2.0-4B at 4 loops comes close to much larger models
  on reasoning benchmarks, and writes fewer tokens to get there. These are
  NVIDIA's own numbers, from single runs.
- **They save memory for weights, not computing time**: each loop costs
  about as much as running a layer block again. Fewer output tokens can
  offset part of that.
- **The KV cache does not shrink by itself**: by default each loop keeps its
  own cache. Ouro-2.6B, with 48 layers run 4 times, keeps 192 cache slots.
  Dory2.0 offers "last-loop" caching, which keeps the cache at the one-loop
  size, at some cost in accuracy. Long contexts are therefore not solved by
  looping alone.
- **Runtimes are not ready yet**: support in llama.cpp, which QVAC builds on,
  is still in open pull requests (Ouro: ggml-org/llama.cpp#29823; Dory2.0:
  #32766). Until they are merged, these models need a patched llama.cpp, and
  QVAC cannot load them.

Plan, in order:

1. Build the patched llama.cpp in its own folder, without touching the
   running services, and run Dory2.0-4B and Ouro-2.6B on the CPU. The BF16
   Dory file is about 8 GB, and the GPU has about 1.4 GB free with the
   services up (10.6 of 12 GB used): a GPU run needs a window with one model moved off.
2. Measure them with the existing qvac-lab sets (the 36 hard questions in
   it/en/fr, HealthFile's 40 checks) at 1, 2, 3 and 4 loops: accuracy,
   tokens written, speed, weight memory and KV memory, against `qwen35-4b`
   and `qwen35b`. Dory is trained for English, so the Italian and French
   results matter on their own.
3. Try loading the same GGUF files in `qvac serve`. A clear report of what
   fails, and why, is useful feedback for the QVAC team (axis 1).
4. If a looped model holds up on FamilyLife's tasks, test it as an agent
   model in M2: an adjustable number of loops fits "think more for a hard
   step, less for an easy one".

## Axis 3: agentic AI, towards a team of agents for each person

The long-term goal: every person in the family has their own team of agents
to talk to, for any kind of support, and the team gets better at helping
that person over time.

M2 (SPEC.md, section 7) builds the foundation: agent cards, a tool registry,
triggers, approvals, the trace and the hard rules. The steps after it, each
one measured before the next:

1. **One personal agent per person.** It is the person's first point of
   contact in the app and by voice, and sees only what that person may see.
   It answers, proposes and asks for confirmation, as the M2 rules require.
2. **A memory per person that the person can read.** It holds preferences,
   recurring needs and corrections ("I meant the dentist, not the doctor"),
   stored at home, shown in My space, editable and erasable. Getting better
   means a better memory and better instructions, measured on each person's
   own tasks, not training a model.
3. **A team behind the personal agent.** Specialist agents (calendar and
   errands, health papers, school, money and taxes, travel), each with its
   own narrow scope and tools. The personal agent hands requests to them and
   keeps the person in the loop. A specialist never sees more than the person
   it works for.
4. **Learning from outcomes.** What the person confirmed, corrected or
   rejected goes back into that person's memory and instructions. An
   evaluation set per person checks that changes actually help, and nothing
   changes without the person seeing what changed.

Limits that stay in place throughout: data never leaves the house unless a
card says so, agents cannot widen their own permissions, every run is in the
trace, and Health or Taxes data never goes with an outbound tool.

What to learn on the way, and write down: agent loops and planning, tool
calling with small local models, memory designs, multi-agent hand-offs, MCP,
and how to evaluate agents on real tasks rather than on benchmarks.
