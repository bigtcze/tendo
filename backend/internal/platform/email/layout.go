package email

// htmlLayout is the one shared, responsive email layout. Styling is inline
// because mail clients ignore external stylesheets. Colors are the Steel Blue
// light tokens (frontend/src/designTokens.ts). Tables keep the structure stable
// in clients that ignore modern CSS. There are no scripts, remote images,
// tracking pixels or external fonts. html/template escapes every dynamic value.
const htmlLayout = `<!DOCTYPE html>
<html lang="{{.Lang}}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Subject}}</title>
<style>
@media (max-width: 620px) {
  .pad { padding: 20px !important; }
}
</style>
</head>
<body style="margin:0;padding:0;background-color:#F5F6F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#202833;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F6F8;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background-color:#FFFFFF;border:1px solid #DCE1E7;border-radius:8px;">
<tr><td class="pad" style="padding:20px 32px;background-color:#245BB5;border-radius:8px 8px 0 0;">
<span style="font-size:22px;font-weight:700;letter-spacing:0.2px;color:#FFFFFF;">{{.Brand}}</span>
</td></tr>
<tr><td class="pad" style="padding:28px 32px 8px 32px;">
<h1 style="margin:0 0 12px 0;font-size:20px;line-height:1.3;font-weight:700;color:#202833;word-wrap:break-word;overflow-wrap:anywhere;">{{.Heading}}</h1>
{{range .Body}}<p style="margin:0 0 12px 0;font-size:15px;line-height:1.5;color:#202833;word-wrap:break-word;overflow-wrap:anywhere;">{{.}}</p>
{{end}}</td></tr>
{{range .Sections}}<tr><td class="pad" style="padding:12px 32px 4px 32px;">
<h2 style="margin:0 0 8px 0;font-size:14px;line-height:1.3;font-weight:700;color:#556170;text-transform:uppercase;letter-spacing:0.4px;">{{.Title}}</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #DCE1E7;">
{{range .Entries}}<tr><td style="padding:10px 0;border-bottom:1px solid #DCE1E7;font-size:15px;line-height:1.4;color:#202833;word-wrap:break-word;overflow-wrap:anywhere;">
{{if .URL}}<a href="{{.URL}}" style="color:#245BB5;font-weight:600;text-decoration:underline;">{{.Title}}</a>{{else}}<strong>{{.Title}}</strong>{{end}}
{{if .Detail}}<div style="font-size:13px;color:#556170;margin-top:2px;">{{.Detail}}</div>{{end}}
</td></tr>
{{end}}</table>
</td></tr>
{{end}}{{if .Footnote}}<tr><td class="pad" style="padding:0 32px 12px 32px;font-size:14px;line-height:1.5;color:#556170;word-wrap:break-word;overflow-wrap:anywhere;">{{.Footnote}}</td></tr>
{{end}}<tr><td class="pad" style="padding:20px 32px 28px 32px;" align="left">
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background-color:#245BB5;border-radius:6px;mso-padding-alt:12px 22px;">
<a href="{{.ActionURL}}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:6px;">{{.ActionLabel}}</a>
</td></tr></table>
</td></tr>
<tr><td class="pad" style="padding:14px 32px;background-color:#F5F6F8;border-top:1px solid #DCE1E7;border-radius:0 0 8px 8px;font-size:12px;line-height:1.4;color:#556170;">{{.Footer}}{{if .FooterURL}}<br><a href="{{.FooterURL}}" style="color:#245BB5;text-decoration:underline;">{{.FooterLabel}}</a>{{end}}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`

// textLayout is the plain-text alternative built from the same view. Its links
// are the full URLs, so the text is usable without HTML.
const textLayout = `{{.Heading}}

{{range .Body}}{{.}}

{{end}}{{range .Sections}}{{.Title}}
{{range .Entries}}- {{.Title}}{{if .Detail}} ({{.Detail}}){{end}}{{if .URL}}
  {{.URL}}{{end}}
{{end}}
{{end}}{{if .Footnote}}{{.Footnote}}

{{end}}{{.ActionLabel}}: {{.ActionURL}}

{{.Footer}}{{if .FooterURL}}
{{.FooterLabel}}: {{.FooterURL}}{{end}}
`
