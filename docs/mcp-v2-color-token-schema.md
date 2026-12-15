# MCP V2 color token schema

`get_color_tokens` returns the legacy response unchanged for V1 palettes. For V2 palettes, the response has the existing metadata fields (`id`, `name`, `theme`, `shadeSteps`) and these canonical color fields:

- `roles`: `primary`, `secondary`, `accent`, and `neutral`, each with `base` and the supported numeric shade keys.
- `semantic`: scalar hex strings for `success`, `warning`, `error`, and `info`.
- `tokens`: scalar hex strings for `background` and `surface`.

This is a schema change for V2 MCP consumers: semantic values move out of `roles` and are no longer represented as shade scales; background and surface are exposed as scalar values in `tokens`. Text and border are not included. V1 response structure and saved-palette behavior remain unchanged.
