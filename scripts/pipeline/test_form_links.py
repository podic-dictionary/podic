"""变形关联回归测试：python3 -m unittest discover -s scripts/pipeline -p 'test_*.py'。"""

import csv
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_fr
import build_pack
import common


class FormLinksTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.raw = self.root / "raw"
        self.raw.mkdir()
        self.work = self.root / "work"
        for attr, path in (("RAW", self.raw), ("WORK", self.work)):
            patcher = patch.object(common, attr, path)
            patcher.start()
            self.addCleanup(patcher.stop)

    def build(self, lang):
        out = self.root / f"{lang}.db"
        with patch.object(sys, "argv", ["build_pack.py", "--lang", lang, "--out", str(out)]):
            build_pack.main()
        with sqlite3.connect(out) as db:
            rows = db.execute(
                "SELECT form_norm, headword FROM form JOIN entry ON entry.id = form.entry_id"
            ).fetchall()
            self.assertEqual(len(rows), len(set(rows)))
            return set(rows)

    def test_lexique_to_pack_preserves_headword_identity(self):
        # allures 只归 allure；avions 对应两个合法词元。检索形式仍去变音。
        rows = [
            ("préférer", "préférer", "VER"),
            ("préféra", "préférer", "VER"),
            ("être", "être", "VER"),
            ("était", "être", "VER"),
            ("allure", "allure", "NOM"),
            ("allures", "allure", "NOM"),
            ("alluré", "alluré", "ADJ"),
            ("avoir", "avoir", "AUX"),
            ("avions", "avoir", "AUX"),
            ("avion", "avion", "NOM"),
            ("avions", "avion", "NOM"),
            ("sur", "sur", "ADJ"),
            ("sures", "sur", "ADJ"),
            ("sûr", "sûr", "ADJ"),
            ("sûres", "sûr", "ADJ"),
        ]
        with (self.raw / "Lexique383.tsv").open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f, delimiter="\t")
            writer.writerow(["ortho", "lemme", "cgram", "genre", "nombre", "phon",
                             "freqlemlivres", "freqfilms2", "islem"])
            for ortho, lemma, cgram in rows:
                writer.writerow([ortho, lemma, cgram, "", "", "", "1", "1", "0"])

        build_fr.main()
        forms = list(common.read_jsonl(self.work / "fr" / "forms.jsonl"))
        self.assertIn({"form_norm": "prefera", "entry_headword": "préférer", "rule": "ver--"}, forms)
        # 未知的精确词头不能错误回退到 norm 相同的词条。
        with (self.work / "fr" / "forms.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps({"form_norm": "inconnu", "entry_headword": "suŕ",
                                "rule": "test"}) + "\n")
        self.assertEqual(self.build("fr"), {
            ("prefera", "préférer"), ("etait", "être"),
            ("allures", "allure"), ("avions", "avoir"), ("avions", "avion"),
            ("sures", "sur"), ("sures", "sûr"),
        })

    def test_existing_normalized_key_contract(self):
        work = self.work / "en"
        work.mkdir(parents=True)
        common.write_jsonl(work / "entries.jsonl", [
            {"headword": "run", "norm": "run"},
            {"headword": "Run", "norm": "run"},
        ])
        common.write_jsonl(work / "forms.jsonl", [
            {"form_norm": "ran", "entry_norm": "run", "rule": "past"},
            {"form_norm": "run", "entry_norm": "run", "rule": "same"},
            {"form_norm": "ran", "entry_norm": "run", "rule": "past"},
        ])
        self.assertEqual(self.build("en"), {("ran", "run"), ("ran", "Run")})

    def test_japanese_reading_marker_unchanged(self):
        work = self.work / "ja"
        work.mkdir(parents=True)
        common.write_jsonl(work / "entries.jsonl", [{"headword": "学校", "norm": "学校"}])
        common.write_jsonl(work / "forms.jsonl", [
            {"form_norm": "がっこう", "entry_norm": "学校", "rule": "reading"},
            {"form_norm": "がこう", "entry_norm": "学校", "rule": "reading-approx"},
        ])
        self.assertEqual(self.build("ja"), {("がっこう", "学校"), ("がこう", "学校")})
        with sqlite3.connect(self.root / "ja.db") as db:
            self.assertEqual(db.execute(
                "SELECT value FROM meta WHERE key='ja_reading_rules'"
            ).fetchone(), ("2",))


if __name__ == "__main__":
    unittest.main()
