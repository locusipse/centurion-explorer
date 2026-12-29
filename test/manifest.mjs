/**
 * A test bundle's `bundle.json`: every field of the manifest, empty unless @p fields gives it. `output_contract` admits any
 * object.
 */
export const manifest = (fields) => ({
  schema_version: 2,
  purpose: "A bundle of Explorer's tests.",
  requires: [],
  output_contract: { required: {} },
  needs: [],
  pools: {},
  options: {},
  steps: [],
  gates: [],
  children: [],
  effects: { writes: [], never: [] },
  slots: [],
  ...fields,
});
