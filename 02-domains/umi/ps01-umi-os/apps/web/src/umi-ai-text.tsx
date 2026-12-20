// Only inline emphasis and common document blocks are displayed. Model text
// stays inside React text nodes, including URLs, raw HTML and embedded images.
function emphasis(line:string){
  return line.split(/(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*)/).map((part,i)=>
    part.startsWith('**')&&part.endsWith('**')||part.startsWith('__')&&part.endsWith('__')
      ?<strong key={i}>{part.slice(2,-2)}</strong>:part.startsWith('*')&&part.endsWith('*')&&part.length>2
        ?<em key={i}>{part.slice(1,-1)}</em>:part);
}
export function AiText({text}:{text:string}){
  return <div style={{overflowWrap:'anywhere'}}>{text.split(/\r?\n/).map((s,i)=>{
    const row=s.trim();
    if(!row||/^[-*_]{3,}$/.test(row))return null;
    if(/^#{1,6}\s/.test(row))return <h4 key={i}>{emphasis(row.replace(/^#{1,6}\s+/,''))}</h4>;
    if(row.startsWith('>'))return <blockquote key={i}>{emphasis(row.slice(1).trim())}</blockquote>;
    return <p key={i}>{emphasis(row.replace(/^[-*]\s+/,'• '))}</p>;
  })}</div>;
}
