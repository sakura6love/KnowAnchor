import tempfile
import unittest
from pathlib import Path

from backend.app import config, db
from backend.app.core import concept_graph, doc_parser


class V2Core(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = config.DATA
        config.DATA = Path(self.tmp.name)
        db.init()

    def tearDown(self):
        config.DATA = self.old
        self.tmp.cleanup()

    def test_multi_format(self):
        from backend.app.core.pdf_parser import sample
        pdf_path = Path(self.tmp.name) / 'a.pdf'
        pdf_path.write_bytes(sample())
        book = doc_parser.parse_file(pdf_path, 'a.pdf', 'textbook')
        self.assertEqual(book['file_type'], 'pdf')
        self.assertTrue(book['rows'])

        from pptx import Presentation
        prs = Presentation()
        slide = prs.slides.add_slide(prs.slide_layouts[1])
        slide.shapes.title.text = 'Round Robin'
        slide.placeholders[1].text_frame.text = 'Fixed slice'
        slide.notes_slide.notes_text_frame.text = '备注'
        pptx_path = Path(self.tmp.name) / 'b.pptx'
        prs.save(str(pptx_path))
        book = doc_parser.parse_file(pptx_path, 'b.pptx', 'slides')
        self.assertEqual(book['file_type'], 'pptx')
        self.assertTrue(book['rows'][0]['speaker_notes'])

        from docx import Document
        document = Document()
        document.add_heading('CPU', level=1)
        document.add_paragraph('FIFO body')
        docx_path = Path(self.tmp.name) / 'c.docx'
        document.save(str(docx_path))
        book = doc_parser.parse_file(docx_path, 'c.docx', 'handout')
        self.assertEqual(book['file_type'], 'docx')
        self.assertTrue(book['rows'])

        md_path = Path(self.tmp.name) / 'g.md'
        md_path.write_text('# G\n\nFIFO 先进先出\n', encoding='utf8')
        book = doc_parser.parse_file(md_path, 'g.md', 'glossary')
        self.assertEqual(book['rows'][0]['doc_role'], 'glossary')

    def test_graph_contrast_no_score(self):
        with db.database() as conn:
            concept_graph.add_edge(conn, 1, 'FIFO', 'Round Robin', 'related', 0.6)
            concept_graph.add_edge(conn, 1, 'FIFO', 'FCFS', 'contrast', 0.6)
        with db.database() as conn:
            related, _ = concept_graph.score(conn, 1, ['FIFO'], ['Round Robin'])
            contrast, confusable = concept_graph.score(conn, 1, ['FIFO'], ['FCFS'])
            empty, _ = concept_graph.score(conn, 1, [], ['Round Robin'])
        self.assertGreater(related, 0)
        self.assertEqual(contrast, 0.0)
        self.assertTrue(confusable)
        self.assertEqual(empty, 0.0)


if __name__ == '__main__':
    unittest.main()
