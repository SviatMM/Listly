import { useEffect, useState } from 'react'
import { Icon } from './icons'

function Thumbnail({ file }: { file: File }) {
  const [src, setSrc] = useState('')
  const ext = file.name.split('.').pop()!.toUpperCase()
  useEffect(() => {
    if (!/^(JPEG|JPG|PNG|WEBP)$/.test(ext)) return
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [ext, file])
  return src
    ? <img alt="" src={src} onError={() => setSrc('')} />
    : <span aria-hidden="true" className={ext === 'PDF' || ext === 'DOCX' ? 'document-card' : ''}>{ext}</span>
}

export function Attachments({ files, live, busy, remove }: {
  files: File[]
  live: boolean
  busy: boolean
  remove: (index: number) => void
}) {
  return (
    <section className="attachments" aria-label="Files for this command">
      <ul>
        {files.map((file, i) => (
          <li key={file.name + '-' + file.lastModified + '-' + i}>
            <Thumbnail file={file} />
            <span className="attachment-name" title={file.name}>{file.name}</span>
            <button type="button" disabled={busy} aria-label={'Remove ' + file.name} onClick={() => remove(i)}>
              <Icon name="close" size={13} />
            </button>
          </li>
        ))}
      </ul>
      <p role="status" id="attachment-disclosure">{live
        ? 'Send shares this message and files with OpenAI for one task draft. Exclude sensitive data.'
        : 'Demo previews only. Remove files to send a text command.'}</p>
    </section>
  )
}
