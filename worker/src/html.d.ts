// .html files are bundled as text by wrangler's default module rules
declare module '*.html' {
	const content: string;
	export default content;
}
