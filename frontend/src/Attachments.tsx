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
  const [showInfo, setShowInfo] = useState(false)
  const disclosure = live
    ? 'Sent to OpenAI only when you click Send. Exclude sensitive data.'
    : 'Demo mode: files stay local and are not uploaded.'

  return (
    <section className="attachments" aria-label="Files for this command">
      <div className="attachments-row">
        <ul>
          {files.map((file, i) => (
            <li key={file.name + '-' + file.lastModified + '-' + i}>
              <Thumbnail file={file} />
              <span className="attachment-name" title={file.name}>{file.name}</span>
              <button
                type="button"
                className="attachment-remove"
                disabled={busy}
                aria-label={'Remove ' + file.name}
                onClick={() => remove(i)}
              >
                <Icon name="close" size={12} />
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="attachment-info-btn"
          aria-label="Attachment upload info"
          aria-expanded={showInfo}
          aria-controls="attachment-disclosure"
          title={disclosure}
          onClick={() => setShowInfo(open => !open)}
        >
          <Icon name="info" size={15} />
        </button>
      </div>
      <p id="attachment-disclosure" className={showInfo ? 'attachment-info-note' : 'sr-only'}>
        {disclosure}
      </p>
    </section>
  )
}
