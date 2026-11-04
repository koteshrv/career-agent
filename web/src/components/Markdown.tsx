import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';

/** A posting's description. Its own file so ReadingPane can load it on demand. */
export default function Markdown({ children }: { children: string }) {
  return <ReactMarkdown rehypePlugins={[rehypeRaw, rehypeSanitize]}>{children}</ReactMarkdown>;
}
