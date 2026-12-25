# Thesaurus evaluation dataset attribution

## SWORDS v1.1

This snapshot includes processed examples derived from SWORDS:

- Lee, Mina, Chris Donahue, Robin Jia, Alexander Ippolito, and Percy Liang. 2021. *SWORDS: A Benchmark for Lexical Substitution with Improved Data Coverage and Quality*.
- Source: https://github.com/p-lambda/swords
- License: Creative Commons Attribution 3.0 United States (CC-BY-3.0-US)

SWORDS contexts are drawn from CoInCo / MASC. Those source materials are also distributed under CC-BY-3.0-US in the SWORDS release used here.

Human substitute labels are preserved as non-exhaustive references. Multi-word substitutes are retained in `references.unsupportedReplacements` because the current thesaurus substitutes a single word.

## CoInCo

An optional importer can convert the SWORDS-formatted CoInCo release. CoInCo is not included in the default committed snapshot because SWORDS already reannotates a CoInCo sample with denser judgments.

## SemEval-2007 Task 10

The importer can read a local copy of the SemEval-2007 English Lexical Substitution data. The raw corpus is not committed. Redistribution terms for that release are less clear than SWORDS, so SemEval examples stay in local cache unless a license is confirmed.

## Generated and organic examples

LLM-generated examples are provisional. Organic examples are added only when a developer explicitly exports a lookup from the development inspector.
