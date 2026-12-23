# A scaling curve claims its shape and not its points

**Cost** is heavy-tailed, so an **Assessment** has real sampling error and
`summary.md` has said so from the start: *a difference is not real when the two
intervals overlap*. A data-scaling curve is several Assessments read against each
other, which means that rule governs every pair of points on it, and the
arithmetic is unforgiving. The `llm` **Decider** over 200 **Positions** had a
standard deviation near 320 cp, a 95% half-width of about ±44 cp; at 800
Positions that falls to roughly ±22 cp, and repeated `search` Assessments over
`main-800` still land anywhere in 33.8–39.0 cp. A decade of training data that
buys 10 cp is therefore invisible at this **Suite** size, and the top of any such
curve — where the returns have flattened, which is the interesting end — is
exactly where the steps are smallest.

So a curve's claim is its **shape**: that Cost falls with training data, roughly
how fast, and where it stops falling. Adjacent points whose intervals overlap are
reported as *not separated*, in those words, and never as a difference with a
direction. This is written down before any model is trained, so that it is a rule
and not a reading of numbers already in hand.

**The flattening point is the finding, and it survives the rule.** Locating the
knee needs only that the early steps separate — and they will, because the first
decades of data move Cost by hundreds of centipawns, not tens. What the rule
forbids is the sentence nobody needs: that 1M positions beat 100k by 8 cp.

## Considered Options

- **Enlarge the Suite until the top of the curve separates.** The honest fix, and
  refused on arithmetic: the interval shrinks with the square root of the
  Positions, so separating a 10 cp step wants something like ten thousand of
  them, and every Position costs a **Judge** search and an **Assessment** of every
  point on the curve.
- **Repeat each point and average.** Narrows run-to-run wobble and does nothing
  to sampling error across Positions, which is the term that dominates here —
  `summary.md` already warns that the interval describes the second and not the
  first.
- **Report points without intervals and let the reader infer the shape.**
  Rejected: without intervals a flat top looks like a measurement, and the whole
  risk is a reader taking an unresolved step for a real one.
