import '@mantine/tiptap/styles.css';
import { Link, RichTextEditor } from '@mantine/tiptap';
import { useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, type RefObject } from 'react';

/**
 * O editor de texto formatado dos templates `html` (ERP 9.6: Tiptap no RichTextEditor do Mantine, no lugar do CKEditor
 * do Nuvem3; F3-B55). Carregado só quando a aba de templates abre (`lazy`), para não pesar no resto do ERP. As
 * variáveis entram como texto (`{{cliente.nome}}`), pela lista ao lado (`inserirRef`). O que ele produz é sanitizado
 * de novo na API: ele não é a barreira contra XSS.
 */
export default function EditorHtmlTemplate({
  valor,
  aoMudar,
  desabilitado,
  inserirRef,
  rotulo,
}: {
  valor: string;
  aoMudar: (html: string) => void;
  desabilitado?: boolean;
  inserirRef?: RefObject<((texto: string) => void) | null>;
  rotulo: string;
}) {
  const editor = useEditor({
    extensions: [StarterKit.configure({ link: false }), Link.configure({ openOnClick: false })],
    content: valor,
    editable: !desabilitado,
    immediatelyRender: false,
    onUpdate: ({ editor: e }) => aoMudar(e.getHTML()),
    editorProps: { attributes: { 'aria-label': rotulo } },
  });
  useEffect(() => {
    if (!inserirRef) return;
    inserirRef.current = (texto) => editor?.chain().focus().insertContent(texto).run();
    return () => {
      inserirRef.current = null;
    };
  }, [editor, inserirRef]);
  useEffect(() => {
    editor?.setEditable(!desabilitado);
  }, [editor, desabilitado]);
  return (
    <RichTextEditor editor={editor}>
      {!desabilitado && (
        <RichTextEditor.Toolbar sticky stickyOffset={0}>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.Bold />
            <RichTextEditor.Italic />
            <RichTextEditor.Underline />
            <RichTextEditor.Strikethrough />
            <RichTextEditor.ClearFormatting />
          </RichTextEditor.ControlsGroup>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.H1 />
            <RichTextEditor.H2 />
            <RichTextEditor.H3 />
          </RichTextEditor.ControlsGroup>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.BulletList />
            <RichTextEditor.OrderedList />
            <RichTextEditor.Blockquote />
            <RichTextEditor.Hr />
          </RichTextEditor.ControlsGroup>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.Link />
            <RichTextEditor.Unlink />
          </RichTextEditor.ControlsGroup>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.Undo />
            <RichTextEditor.Redo />
          </RichTextEditor.ControlsGroup>
        </RichTextEditor.Toolbar>
      )}
      <RichTextEditor.Content mih={220} />
    </RichTextEditor>
  );
}
