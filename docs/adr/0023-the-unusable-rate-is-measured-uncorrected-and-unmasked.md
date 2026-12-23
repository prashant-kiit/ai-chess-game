# The Unusable rate is measured uncorrected and unmasked

A **Decider** that asks an LLM can be made never to produce an **Illegal**
**Reply**. Two ways, both cheap and both already half-built: re-ask the model
with the rejected Reply quoted back at it until it names an offered **Move**
(`CORRECTIONS` in `decider/llm.ts`, which recovered 14 of 14 lost **Positions**
over the `main` **Suite**), or constrain generation so that only an offered Move
can be produced at all — mask the tokens, or score every offered Move and take
the best. The second drives the Illegal rate to exactly zero on the first
training step of any model, for ever, by construction.

So the headline **Unusable**, **Malformed** and **Illegal** rates of an
**Assessment** are measured with corrections off and nothing masked: one
question, one **Reply**, and whatever the Reply was is what is counted. The
corrected and the masked arms are measured too, and reported beside the headline
rather than instead of it — the gap between masked and unmasked is how much
legality a Decider actually learned as against how much was enforced on its
behalf, which is a number worth having and is not available if enforcement is
always on.

**This makes the harness report a worse number than the Bot would suffer**, and
deliberately. The two are different questions. `playGame` retries, corrects and
comes round again because a **Game** must produce a Move; an Assessment exists to
say what the Decider did, and a Decider whose first Reply is Illegal a tenth of
the time is a different thing from one whose first Reply is always a Move, even
where both finish every Game. Correction is a property of the Bot. The rate is a
property of the Decider.

## Considered Options

- **Headline the corrected rate**, which is what `main` **Assessments** have
  reported so far. Rejected because it conflates the Decider with the harness
  around it: `llama3.2:3b` posted 7.0% on one Assessment and 2.0% on the next
  over the same Suite, and both numbers are "unusable *even after being told
  twice*", which is a measurement of how well correction works and only
  indirectly of the model.
- **Mask by default and report nothing else.** The ordinary engineering choice,
  and the right one for a Bot that must play. Rejected for an Assessment because
  it deletes the measurement: a masked Decider's Illegal rate is zero whatever it
  knows about chess, so the number stops distinguishing anything.
- **Report the raw rate only, and drop the corrected and masked arms.** Rejected
  because the corrected rate is the one that predicts whether a Bot built on this
  Decider can finish a Game, which is a thing somebody will want to know.

## Consequences

- An **Assessment** now has a correction setting, and two Assessments of the same
  Decider at different settings are not comparable on the Unusable family of
  metrics. The setting belongs in the provenance table beside the Suite hash.
- Every existing `llm` Assessment is a corrected one and is not a baseline for an
  uncorrected curve. Re-measured, not reinterpreted.
- `decider/llm.ts` keeps `CORRECTIONS` exactly as it is. Nothing about the Bot
  changes: this is a setting of the bench.
