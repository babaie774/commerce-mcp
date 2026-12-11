// Newer Chrome returns a Promise from scrollIntoView. If an effect returns that value,
// React treats it as a cleanup function and the page crashes on the next render
// ("i is not a function"). This wrapper always returns undefined.
export function scrollToEnd(el: Pick<Element, 'scrollIntoView'> | null | undefined): void {
  el?.scrollIntoView({ block: 'end' });
}
