# Wide CSV schema with all-or-nothing import

Quoll uses one wide CSV, one row per question, with explicit columns for the
five item types. Import is preview plus all-or-nothing: any invalid row blocks
the entire operation. Fill-in items carry a per-question `match` column with
`exact` (diacritics significant) as the default and `loose` (diacritics
insensitive) as the alternative. The format is deliberately friendly to
spreadsheets and language models.

A long format (one row per answer) and a JSON-data column were rejected because
they are harder for humans to scan and more error-prone for AI output. The wide
format's cost is a sparse sheet and a six-option ceiling, which is acceptable for
classroom quizzes.

**Consequences:** the schema is a public contract and needs versioning; replacing
or merging an existing quiz is deferred, so v1 imports always create a new quiz;
CSV import errors must be precise and row-level.
