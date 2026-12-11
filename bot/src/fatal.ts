/** The one kind of failure the Bot does not retry.
 *
 * Everything else is a retry: the Bot never Resigns and never gives up on a
 * backend that is merely down (`spec.md#never-giving-up`). A `Fatal` is not a
 * failure of the app — it is the operator's premise turning out to be wrong,
 * as when `make bot-resume` says there is a Game In Progress and there is
 * none. Retrying a wrong premise would only hide it.
 */
export class Fatal extends Error {
  override readonly name = "Fatal";
}
