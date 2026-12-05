# Official shapes

Each run is `<Dataset>/<family>/<profile>.shex` with its targets (`<profile>.targets.json`); a verified run also has
its verification report (`<profile>.verify.json`). Only a run marked *verified exact* is proven exact; a run
*not verified yet* is the generated shape, still being verified. *Verifier* is the SHA-256 prefix of the code that
verified the run (manifest `source_sha256`); the runs of 19 Nov predate that field and the later verifier fixes.

Total: 104 runs; 104 verified exact, 0 not verified yet, 0 NOT exact.

| Dataset | Family | Profile | Status | Verification (h) | Verifier |
|---|---|---|---|---|---|
| Affymetrix | authority | baseline | verified exact | 9.40 | 4b17abbb |
| Affymetrix | authority | iri_regex | verified exact | 9.90 | 4b17abbb |
| Affymetrix | authority | or_classes | verified exact | 0.00 | 4b17abbb |
| Affymetrix | authority | iri_regex_or_classes | verified exact | 0.00 | 4b17abbb |
| Affymetrix | class_authority | baseline | verified exact | 10.82 | 4b17abbb |
| Affymetrix | class_authority | iri_regex | verified exact | 11.39 | 4b17abbb |
| Affymetrix | class_authority | or_classes | verified exact | 0.00 | 4b17abbb |
| Affymetrix | class_authority | iri_regex_or_classes | verified exact | 0.00 | 4b17abbb |
| ChEBI | authority | baseline | verified exact | 0.28 | 19 Nov (no hash) |
| ChEBI | authority | iri_regex | verified exact | 0.29 | 19 Nov (no hash) |
| ChEBI | authority | or_classes | verified exact | 0.29 | 19 Nov (no hash) |
| ChEBI | authority | iri_regex_or_classes | verified exact | 0.29 | 19 Nov (no hash) |
| ChEBI | class_authority | baseline | verified exact | 0.26 | 19 Nov (no hash) |
| ChEBI | class_authority | iri_regex | verified exact | 0.27 | 19 Nov (no hash) |
| ChEBI | class_authority | or_classes | verified exact | 0.26 | 19 Nov (no hash) |
| ChEBI | class_authority | iri_regex_or_classes | verified exact | 0.27 | 19 Nov (no hash) |
| DBPedia-Subset | authority | baseline | verified exact | 3.33 | 10db7420 |
| DBPedia-Subset | authority | iri_regex | verified exact | 8.92 | 10db7420 |
| DBPedia-Subset | authority | or_classes | verified exact | 0.00 | 10db7420 |
| DBPedia-Subset | authority | iri_regex_or_classes | verified exact | 0.00 | 10db7420 |
| DBPedia-Subset | class_authority | baseline | verified exact | 6.38 | 10db7420 |
| DBPedia-Subset | class_authority | iri_regex | verified exact | 5.13 | 10db7420 |
| DBPedia-Subset | class_authority | or_classes | verified exact | 2.28 | 10db7420 |
| DBPedia-Subset | class_authority | iri_regex_or_classes | verified exact | 3.59 | 10db7420 |
| DrugBank | authority | baseline | verified exact | 0.18 | 19 Nov (no hash) |
| DrugBank | authority | iri_regex | verified exact | 0.19 | 19 Nov (no hash) |
| DrugBank | authority | or_classes | verified exact | 0.19 | 19 Nov (no hash) |
| DrugBank | authority | iri_regex_or_classes | verified exact | 0.19 | 19 Nov (no hash) |
| DrugBank | class_authority | baseline | verified exact | 0.12 | 19 Nov (no hash) |
| DrugBank | class_authority | iri_regex | verified exact | 0.12 | 19 Nov (no hash) |
| DrugBank | class_authority | or_classes | verified exact | 0.12 | 19 Nov (no hash) |
| DrugBank | class_authority | iri_regex_or_classes | verified exact | 0.12 | 19 Nov (no hash) |
| GeoNames | authority | baseline | verified exact | 1.07 | a3718bc7 |
| GeoNames | authority | iri_regex | verified exact | 1.21 | a3718bc7 |
| GeoNames | authority | or_classes | verified exact | 0.00 | a3718bc7 |
| GeoNames | authority | iri_regex_or_classes | verified exact | 0.00 | a3718bc7 |
| GeoNames | class_authority | baseline | verified exact | 1.09 | a3718bc7 |
| GeoNames | class_authority | iri_regex | verified exact | 1.15 | a3718bc7 |
| GeoNames | class_authority | or_classes | verified exact | 0.00 | a3718bc7 |
| GeoNames | class_authority | iri_regex_or_classes | verified exact | 0.00 | a3718bc7 |
| Jamendo | authority | baseline | verified exact | 0.03 | a3718bc7 |
| Jamendo | authority | iri_regex | verified exact | 0.04 | a3718bc7 |
| Jamendo | authority | or_classes | verified exact | 0.02 | a3718bc7 |
| Jamendo | authority | iri_regex_or_classes | verified exact | 0.02 | a3718bc7 |
| Jamendo | class_authority | baseline | verified exact | 0.03 | a3718bc7 |
| Jamendo | class_authority | iri_regex | verified exact | 0.03 | a3718bc7 |
| Jamendo | class_authority | or_classes | verified exact | 0.00 | a3718bc7 |
| Jamendo | class_authority | iri_regex_or_classes | verified exact | 0.00 | a3718bc7 |
| KEGG | authority | baseline | verified exact | 0.16 | 19 Nov (no hash) |
| KEGG | authority | iri_regex | verified exact | 0.17 | 19 Nov (no hash) |
| KEGG | authority | or_classes | verified exact | 0.17 | 19 Nov (no hash) |
| KEGG | authority | iri_regex_or_classes | verified exact | 0.17 | 19 Nov (no hash) |
| KEGG | class_authority | baseline | verified exact | 0.13 | 19 Nov (no hash) |
| KEGG | class_authority | iri_regex | verified exact | 0.13 | 19 Nov (no hash) |
| KEGG | class_authority | or_classes | verified exact | 0.13 | 19 Nov (no hash) |
| KEGG | class_authority | iri_regex_or_classes | verified exact | 0.12 | 19 Nov (no hash) |
| LMDB | authority | baseline | verified exact | 0.12 | a3718bc7 |
| LMDB | authority | iri_regex | verified exact | 0.20 | a3718bc7 |
| LMDB | authority | or_classes | verified exact | 0.00 | a3718bc7 |
| LMDB | authority | iri_regex_or_classes | verified exact | 0.00 | a3718bc7 |
| LMDB | class_authority | baseline | verified exact | 0.10 | a3718bc7 |
| LMDB | class_authority | iri_regex | verified exact | 0.11 | a3718bc7 |
| LMDB | class_authority | or_classes | verified exact | 0.00 | a3718bc7 |
| LMDB | class_authority | iri_regex_or_classes | verified exact | 0.00 | a3718bc7 |
| LinkedTCGA-A | authority | baseline | verified exact | 1.14 | a3718bc7 |
| LinkedTCGA-A | authority | iri_regex | verified exact | 1.94 | a3718bc7 |
| LinkedTCGA-A | authority | or_classes | verified exact | 0.00 | a3718bc7 |
| LinkedTCGA-A | authority | iri_regex_or_classes | verified exact | 0.00 | a3718bc7 |
| LinkedTCGA-A | class_authority | baseline | verified exact | 0.80 | a3718bc7 |
| LinkedTCGA-A | class_authority | iri_regex | verified exact | 0.81 | a3718bc7 |
| LinkedTCGA-A | class_authority | or_classes | verified exact | 0.12 | a3718bc7 |
| LinkedTCGA-A | class_authority | iri_regex_or_classes | verified exact | 0.11 | a3718bc7 |
| LinkedTCGA-E | authority | baseline | verified exact | 6.32 | 10db7420 |
| LinkedTCGA-E | authority | iri_regex | verified exact | 6.57 | 10db7420 |
| LinkedTCGA-E | authority | or_classes | verified exact | 0.00 | 10db7420 |
| LinkedTCGA-E | authority | iri_regex_or_classes | verified exact | 0.00 | 10db7420 |
| LinkedTCGA-E | class_authority | baseline | verified exact | 6.46 | 10db7420 |
| LinkedTCGA-E | class_authority | iri_regex | verified exact | 6.62 | 10db7420 |
| LinkedTCGA-E | class_authority | or_classes | verified exact | 0.00 | 10db7420 |
| LinkedTCGA-E | class_authority | iri_regex_or_classes | verified exact | 0.00 | 10db7420 |
| LinkedTCGA-M | authority | baseline | verified exact | 8.76 | 10db7420 |
| LinkedTCGA-M | authority | iri_regex | verified exact | 9.12 | 10db7420 |
| LinkedTCGA-M | authority | or_classes | verified exact | 0.00 | 10db7420 |
| LinkedTCGA-M | authority | iri_regex_or_classes | verified exact | 0.00 | 10db7420 |
| LinkedTCGA-M | class_authority | baseline | verified exact | 9.00 | b2abd77d |
| LinkedTCGA-M | class_authority | iri_regex | verified exact | 9.21 | b2abd77d |
| LinkedTCGA-M | class_authority | or_classes | verified exact | 0.00 | b2abd77d |
| LinkedTCGA-M | class_authority | iri_regex_or_classes | verified exact | 0.00 | b2abd77d |
| NYT | authority | baseline | verified exact | 0.13 | 19 Nov (no hash) |
| NYT | authority | iri_regex | verified exact | 0.13 | 19 Nov (no hash) |
| NYT | authority | or_classes | verified exact | 0.13 | 19 Nov (no hash) |
| NYT | authority | iri_regex_or_classes | verified exact | 0.14 | 19 Nov (no hash) |
| NYT | class_authority | baseline | verified exact | 0.12 | 19 Nov (no hash) |
| NYT | class_authority | iri_regex | verified exact | 0.12 | 19 Nov (no hash) |
| NYT | class_authority | or_classes | verified exact | 0.12 | 19 Nov (no hash) |
| NYT | class_authority | iri_regex_or_classes | verified exact | 0.12 | 19 Nov (no hash) |
| SWDFood | authority | baseline | verified exact | 0.08 | 19 Nov (no hash) |
| SWDFood | authority | iri_regex | verified exact | 0.09 | 19 Nov (no hash) |
| SWDFood | authority | or_classes | verified exact | 0.08 | 19 Nov (no hash) |
| SWDFood | authority | iri_regex_or_classes | verified exact | 0.09 | 19 Nov (no hash) |
| SWDFood | class_authority | baseline | verified exact | 0.02 | 19 Nov (no hash) |
| SWDFood | class_authority | iri_regex | verified exact | 0.02 | 19 Nov (no hash) |
| SWDFood | class_authority | or_classes | verified exact | 0.02 | 19 Nov (no hash) |
| SWDFood | class_authority | iri_regex_or_classes | verified exact | 0.02 | 19 Nov (no hash) |
