# GitHub fixtures of the Linear plugin

What `daemon/github.ts` reads of GitHub's REST API, in the format of the base's fixtures
(`packages/daemon/test/fixtures/github/`): the response as `gh api` prints it, with
`_source` and `_shape` beside its keys. A listing is a JSON array, which has no place for
those two keys, so `commits-main.json` holds the array under `commits`.

These files were **written by hand** after GitHub's REST reference (`GET /repos/{owner}/
{repo}/pulls/{number}`, `GET /repos/{owner}/{repo}/commits`, `GET /repos/{owner}/{repo}/
compare/{basehead}`), cut to the fields the reader uses and a few around them. They were
not recorded: the build that added them was not allowed a call to GitHub. `test/
fake-github.ts` serves them, and builds the longer listings of the tests in the same form.
