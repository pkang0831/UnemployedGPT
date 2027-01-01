// Old invite bookmarks should land on the public app.
export default function invite(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.writeHead(303, { Location: '/' }).end()
}
