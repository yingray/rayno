import { fileDemoSamples } from './fileDemo';
// `?url&no-inline` keeps each sample a same-origin file. The production CSP blocks `fetch()` of an inlined `data:` URL.
import pdfUrl from './demoFiles/shipment-report.pdf?url&no-inline';
import sheetUrl from './demoFiles/rates.xlsx?url&no-inline';
import audioUrl from './demoFiles/voice-note.mp3?url&no-inline';
import videoUrl from './demoFiles/screen-recording.mp4?url&no-inline';

// Only the app screens import this module. The files load with the screen, so a failed load uses the chunk recovery of the app.
const urls = new Map<string, string>([
  ['demo-file-pdf', pdfUrl], ['demo-file-xlsx', sheetUrl], ['demo-file-audio', audioUrl], ['demo-file-video', videoUrl],
]);
async function fetchSample(ref: string) {
  const response = await fetch(urls.get(ref)!);
  if (!response.ok) throw new Error('The sample file could not be loaded. Try again.');
  return response.blob();
}
/** The loader for a received demo file. Other refs have no demo loader. */
export function demoFileLoader(ref: string | undefined) {
  const sample = fileDemoSamples.find(item => item.ref === ref);
  return sample && (async () => new Blob([await fetchSample(sample.ref)], { type: sample.type }));
}
/** New copies of the sample files for the composer. Each send can use a new set. */
export async function sampleFiles(): Promise<File[]> {
  return Promise.all(fileDemoSamples.map(async sample =>
    new File([await fetchSample(sample.ref)], sample.name, { type: sample.type })));
}
