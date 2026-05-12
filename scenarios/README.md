# Scenario Catalog

Keep scenario definitions as data so the runner engine can stay stable while
the scenario set grows.

## Layout

- `index.js`: catalog definitions, validation, and scenario loading
- `bob/`: drop-in JSON scenarios generated from Bob or curated by hand

## Bob Scenario Format

Each JSON file in `scenarios/bob/` can be either:

```json
{
  "scenario_code": "BOB-A-001",
  "initial_discount": "D1",
  "upgrade_path": "A",
  "discount_action": "inherit"
}
```

or:

```json
{
  "scenarios": [
    {
      "scenario_code": "BOB-A-001",
      "initial_discount": "D1",
      "upgrade_path": "A",
      "discount_action": "inherit"
    },
    {
      "scenario_code": "BOB-B-002",
      "initial_discount": "D4",
      "upgrade_path": "B",
      "discount_action": "replace",
      "replace_with": "D2"
    }
  ]
}
```

## Required Keys

- `scenario_code`
- `initial_discount`: `none`, `D1`, `D2`, `D3`, or `D4`
- `upgrade_path`: `A` or `B`
- `discount_action`: `inherit`, `same`, `replace`, or `remove`

`replace_with` is required only when `discount_action` is `replace`.

Keep `scenario_code` unique across the core matrix and all Bob files.
