<!-- clearslop-ignore-file: this file lists trigger patterns as examples -->
# Indonesian copy rules (CS-ID)

These rules catch Indonesian copy that reads as generated or templated: empty openers, inflated words, claims with no evidence, and chatbot leftovers. Levels: `block` (must be fixed), `warn` (fix unless there is a recorded reason), `hint` (suggestion).

Principle: the scanner only rejects patterns. Voice comes from `.clearslop/DIRECTION.md`, and a replacement must be true. Never invent numbers, names, or quotes to fill the gap.

Rules with a minimum count (CS-ID-009, 010, 011) fire only when the pattern repeats in one file. A single use is normal writing, so look for clusters, not isolated hits.

| ID | Level | Pattern | Detection |
|---|---|---|---|
| CS-ID-001 | warn | Generic era opener | "di era digital", "di era modern", "di zaman sekarang", "di dunia yang serba cepat", "di tengah perkembangan teknologi" |
| CS-ID-002 | warn | Empty summary closer | "kesimpulannya,", "dapat disimpulkan bahwa", "sebagai penutup," |
| CS-ID-003 | warn | Superlative without evidence | "revolusioner", "terdepan", "kelas dunia", "terbaik di kelasnya", "solusi terbaik", "inovatif" |
| CS-ID-004 | warn | Inflated buzzword | "memberdayakan", "tanpa batas", "sinergi", "holistik", "transformasi digital" |
| CS-ID-005 | warn | Universal claim | "untuk semua kebutuhan", "untuk semua orang", "segala kebutuhan", "satu atap" |
| CS-ID-006 | warn | Cliche call to action | "ke level selanjutnya", "ke level berikutnya", "mulai perjalanan", "buka potensi" |
| CS-ID-007 | warn | Chatbot closer pasted into copy | "semoga membantu", "jangan ragu untuk bertanya", "ada yang bisa saya bantu" |
| CS-ID-008 | warn | Signposting announcement | "mari kita bahas", "mari kita selami", "tanpa basa-basi lagi" |
| CS-ID-009 | warn | Repeated not-only contrast | "tidak hanya" or "bukan hanya", three or more times in one file |
| CS-ID-010 | hint | Chained transition words | "selain itu,", "lebih lanjut,", "di samping itu,", "dengan demikian,", four or more in one file |
| CS-ID-011 | hint | Filler phrase | "dalam rangka", "pada dasarnya", "perlu diketahui bahwa", "penting untuk dicatat bahwa", two or more in one file |
| CS-ID-012 | warn | Generic CTA button | A `<button>` reading "mulai sekarang", "selengkapnya", "klik di sini", or "daftar sekarang" |
| CS-ID-013 | warn | Unsourced numeric claim | "NN% lebih cepat", "NN% lebih akurat", "hemat waktu berjam-jam", "10x" |
| CS-ID-014 | warn | Invented statistics | A number with a thousands separator next to "pengguna", "pelanggan", or "unduhan" |
| CS-ID-015 | warn | Placeholder testimonial name | "Budi Santoso", "Siti Aminah", "Andi Wijaya" |
| CS-ID-016 | warn | Fake-candid opener | "jujur saja" |
| CS-ID-017 | hint | Artificially friendly error message | "ups!", "waduh!", "aduh!" |
| CS-ID-018 | hint | Generic placeholder text | "masukkan teks di sini", "ketik sesuatu...", "judul di sini" |

## Not detected by the scanner

- Rhythm tells: forced groups of three, staccato fragments, aphorism formulas, and false ranges.
- Passive voice with no actor, and abstractions given human verbs ("dasbor memahami kebutuhan Anda").
- Copy with no voice at all. Removing slop does not add character, so check the result against `DIRECTION.md`.

## How to fix

1. Start with the subject. Delete the opener and say the first real fact.
2. Replace a superlative with what the product does, or with a source that can be checked.
3. Cut a claim you cannot support. Never write a replacement number.
4. Name who does the action instead of hiding the actor.

## Valid exceptions

Add an entry to `.clearslop/allow.json` with a reason when: the text is a quotation, a title, or dialogue, the phrase is being discussed rather than used, or the figure comes from real connected data. A formal register is not slop by itself.
