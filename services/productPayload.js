const INLINE_IMAGE = '^data:image/';

// Admin uploads are stored as multi-megabyte base64 data URLs inside the
// product documents. Shipping those in a list response would make the payload
// tens of megabytes, so the aggregation strips the bytes in MongoDB itself and
// the serializer turns them into public image URLs instead. The real bytes are
// streamed on demand from /api/products/:catalogId/image[/:index].
const stripInlineImagesPipeline = [
  {
    $set: {
      image: {
        $cond: [
          { $regexMatch: { input: { $ifNull: ['$image', ''] }, regex: INLINE_IMAGE } },
          '',
          { $ifNull: ['$image', ''] },
        ],
      },
      images: {
        $map: {
          input: { $ifNull: ['$images', []] },
          as: 'img',
          in: {
            $cond: [
              { $regexMatch: { input: { $ifNull: ['$$img', ''] }, regex: INLINE_IMAGE } },
              '',
              '$$img',
            ],
          },
        },
      },
      imageColorEntries: {
        $map: {
          input: { $objectToArray: { $ifNull: ['$imageColors', {}] } },
          as: 'entry',
          in: {
            $let: {
              vars: { idx: { $indexOfArray: [{ $ifNull: ['$images', []] }, '$$entry.k'] } },
              in: {
                i: { $cond: [{ $eq: ['$$idx', -1] }, -1, '$$idx'] },
                c: '$$entry.v',
                k: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$$idx', -1] },
                        { $not: { $regexMatch: { input: { $ifNull: ['$$entry.k', ''] }, regex: INLINE_IMAGE } } },
                      ],
                    },
                    '$$entry.k',
                    '',
                  ],
                },
              },
            },
          },
        },
      },
    },
  },
  { $unset: 'imageColors' },
];

function apiOrigin(req) {
  const configured = process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL;
  if (configured) return configured.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

function serializeProduct(data, origin) {
  const catalogId = data.catalogId ?? data.id;
  const image = (index) => (index === undefined
    ? `${origin}/api/products/${catalogId}/image`
    : `${origin}/api/products/${catalogId}/image/${index}`);

  const rawImages = Array.isArray(data.images) ? data.images : [];
  // An empty marker means the stored value was an inline base64 data URL.
  const images = rawImages.map((source, index) => (source === '' ? image(index) : source));

  const imageColors = {};
  for (const entry of data.imageColorEntries || []) {
    const key = entry.i >= 0 ? images[entry.i] : entry.k;
    if (key) imageColors[key] = entry.c;
  }

  const { imageColorEntries, ...rest } = data;
  return { ...rest, id: catalogId, image: data.image === '' ? image() : data.image, images, imageColors };
}

function sortCatalogue(products) {
  return products.sort((a, b) => {
    if ((b.sales || 0) !== (a.sales || 0)) return (b.sales || 0) - (a.sales || 0);
    if ((b.popular || 0) !== (a.popular || 0)) return (b.popular || 0) - (a.popular || 0);
    return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
  });
}

module.exports = { apiOrigin, serializeProduct, sortCatalogue, stripInlineImagesPipeline };
