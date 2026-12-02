# Vendored browser libraries

| File | Library | Version | sha256 | Source | License |
|---|---|---|---|---|---|
| `purify.min.js` | DOMPurify | 3.4.18 (released 2026-11-14) | `8053ee2a6a09f9d50f7fcd6fb7f07072f52c7f3fa9aa12147cab4feaf65ee970` | `npm pack dompurify@3.4.18` (npm integrity `sha512-ofe3wI/uNm68HInABYFJYqQxRw1EaKAjNdrFVKqjUY+UZurvNd2L/HuQe097s/4RivWiZyP6tT7aoT8atjfhwg==`), `dist/purify.min.js` unchanged | MPL-2.0 OR Apache-2.0 |

Added 2026-12-02 (Kyle: "DOMPurify is OK"): the second stage of `ui/shared/safemd.js`, after its own allowlist, for model
and transcript markdown on the lab dashboard and the public site. `test/safemd.test.js` checks the file against the
sha256 above. To upgrade: a 3.x release at least two weeks old, the same `npm pack`, then update this table.
