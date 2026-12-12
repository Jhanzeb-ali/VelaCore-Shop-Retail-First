import { Router } from 'express';
import {
  requireAuth,
  requireOwner,
  resolveAuthFromRequest,
  type AuthRequest,
} from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  createCategorySchema,
  createProductSchema,
  listCategoriesQuerySchema,
  listProductsQuerySchema,
  updateCategorySchema,
  updateProductSchema,
  uploadDocumentSchema,
  uploadImageSchema,
} from '../lib/validations/catalog.ts';
import {
  deleteAssetIfUnreferenced,
  isValidStorageKey,
  resolveAndReadAuthorizedAsset,
  storeValidatedDocument,
  storeValidatedProductImage,
} from '../services/image.service.ts';
import {
  createCategory,
  getCategoryById,
  listCategories,
  setCategoryStatus,
  updateCategory,
} from '../services/category.service.ts';
import {
  createProduct,
  getProductDetail,
  getProductPriceHistory,
  listProducts,
  removeProductImage,
  setProductStatus,
  updateProduct,
} from '../services/product.service.ts';

const router = Router();

function sendError(res: import('express').Response, status: number, code: string, message: string) {
  res.status(status).json({
    success: false,
    error: { code, message },
    message,
  });
}

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// ---------------------------------------------------------------------------
// Images & Assets (Public product/logo serving + Private receipt/doc RBAC)
// ---------------------------------------------------------------------------

router.get('/images/:storageKey', async (req, res) => {
  try {
    const key = String(req.params.storageKey || '');
    if (!isValidStorageKey(key)) {
      sendError(res, 400, 'INVALID_IMAGE_KEY', 'Invalid image key');
      return;
    }

    // Attempt optional session resolution (never fails here for public product/logo assets;
    // private assets, backup keys, and unlinked drafts check auth inside resolveAndReadAuthorizedAsset)
    const authResolution = await resolveAuthFromRequest(req, res, { checkCsrf: false });
    const authUser = authResolution.authenticated
      ? { id: authResolution.user.id, role: authResolution.user.role }
      : null;

    const result = await resolveAndReadAuthorizedAsset({
      storageKey: key,
      authUser,
    });

    if (!result.allowed) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      sendError(res, result.status, result.code, result.message);
      return;
    }

    res.setHeader('Content-Type', result.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (result.isPublic) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      const safeFilename = result.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    }
    res.send(result.buffer);
  } catch (error) {
    console.error('Image serve error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load image');
  }
});

const createImageUploadHandler =
  (purpose: 'product' | 'logo') =>
  async (req: AuthRequest, res: import('express').Response) => {
    try {
      const parsed = uploadImageSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message || 'Invalid image payload'
        );
        return;
      }

      const result = await storeValidatedProductImage({
        actorId: req.authUser!.id,
        actorRole: req.authUser!.role,
        fileName: parsed.data.fileName,
        declaredMimeType: parsed.data.mimeType,
        dataBase64: parsed.data.dataBase64,
        purpose,
        ipAddress: req.ip || null,
      });

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.status(201).json({
        success: true,
        storageKey: result.storageKey,
        url: result.url,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        checksumSha256: result.checksumSha256,
        storageBackend: result.storageBackend,
      });
    } catch (error) {
      console.error('Upload image error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to store uploaded image in Cloudflare R2');
    }
  };

router.post(
  '/products/upload-image',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  createImageUploadHandler('product')
);
router.post(
  '/uploads/image',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  createImageUploadHandler('product')
);
router.post(
  '/uploads/logo',
  requireAuth,
  requireOwner,
  requirePermission('settings:manage'),
  createImageUploadHandler('logo')
);
router.post(
  '/uploads/document',
  requireAuth,
  requireOwner,
  requirePermission('settings:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = uploadDocumentSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message || 'Invalid document payload'
        );
        return;
      }

      const result = await storeValidatedDocument({
        actorId: req.authUser!.id,
        actorRole: req.authUser!.role,
        fileName: parsed.data.fileName,
        declaredMimeType: parsed.data.mimeType,
        dataBase64: parsed.data.dataBase64,
        ipAddress: req.ip || null,
      });

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.status(201).json({
        success: true,
        storageKey: result.storageKey,
        fileName: result.fileName,
        url: result.url,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        checksumSha256: result.checksumSha256,
        storageBackend: result.storageBackend,
      });
    } catch (error) {
      console.error('Upload document error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to store uploaded document in Cloudflare R2');
    }
  }
);

router.delete(
  '/products/images/:storageKey',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const key = String(req.params.storageKey || '');
      if (!isValidStorageKey(key)) {
        sendError(res, 400, 'INVALID_IMAGE_KEY', 'Invalid image key');
        return;
      }
      const deleted = await deleteAssetIfUnreferenced(key);
      res.json({ success: true, deleted });
    } catch (error) {
      console.error('Cleanup image error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to clean up image');
    }
  }
);

router.delete(
  '/products/:id/image',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }
      const result = await removeProductImage(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, product: result.product });
    } catch (error) {
      console.error('Remove product image error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to remove product image');
    }
  }
);

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

router.get(
  '/categories',
  requireAuth,
  requirePermission('products:read'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = listCategoriesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid query');
        return;
      }
      const result = await listCategories({
        q: parsed.data.q,
        status: parsed.data.status,
        role: req.authUser!.role,
      });
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, categories: result.categories });
    } catch (error) {
      console.error('Fetch categories error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to fetch categories');
    }
  }
);

router.get(
  '/categories/:id',
  requireAuth,
  requirePermission('products:read'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid category ID');
        return;
      }
      const category = await getCategoryById(id, req.authUser!.role);
      if (!category) {
        sendError(res, 404, 'NOT_FOUND', 'Category not found');
        return;
      }
      res.json({ success: true, category });
    } catch (error) {
      console.error('Get category error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load category');
    }
  }
);

router.post(
  '/categories',
  requireAuth,
  requireOwner,
  requirePermission('categories:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid category data');
        return;
      }
      const result = await createCategory(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(201).json({ success: true, category: result.category });
    } catch (error) {
      console.error('Create category error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to create category');
    }
  }
);

router.patch(
  '/categories/:id',
  requireAuth,
  requireOwner,
  requirePermission('categories:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid category ID');
        return;
      }
      const parsed = updateCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid category update');
        return;
      }
      const result = await updateCategory(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, category: result.category });
    } catch (error) {
      console.error('Update category error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update category');
    }
  }
);

router.post(
  '/categories/:id/archive',
  requireAuth,
  requireOwner,
  requirePermission('categories:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid category ID');
        return;
      }
      const result = await setCategoryStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'archived',
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, category: result.category });
    } catch (error) {
      console.error('Archive category error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to archive category');
    }
  }
);

router.post(
  '/categories/:id/restore',
  requireAuth,
  requireOwner,
  requirePermission('categories:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid category ID');
        return;
      }
      const result = await setCategoryStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'active',
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, category: result.category });
    } catch (error) {
      console.error('Restore category error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to restore category');
    }
  }
);

router.delete(
  '/categories/:id',
  requireAuth,
  requireOwner,
  requirePermission('categories:manage'),
  (_req, res) => {
    sendError(
      res,
      405,
      'ARCHIVE_ONLY',
      'Permanent deletion of categories is disabled to protect historical product references. Archive the category instead.'
    );
  }
);

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

router.get(
  '/products',
  requireAuth,
  requirePermission('products:read'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = listProductsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid product query');
        return;
      }

      const result = await listProducts({
        q: parsed.data.q,
        categoryId: parsed.data.categoryId,
        stock: parsed.data.stock,
        status: parsed.data.status,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        role: req.authUser!.role,
      });

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.json({
        success: true,
        products: result.products,
        pagination: result.pagination,
      });
    } catch (error) {
      console.error('List products error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load products');
    }
  }
);

router.get(
  '/products/:id/price-history',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }
      const result = await getProductPriceHistory(id);
      if (!result) {
        sendError(res, 404, 'NOT_FOUND', 'Product not found');
        return;
      }
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('Get price history error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load product price history');
    }
  }
);

router.get(
  '/products/:id',
  requireAuth,
  requirePermission('products:read'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }
      const detail = await getProductDetail(id, req.authUser!.role);
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Product not found');
        return;
      }
      res.json({ success: true, ...detail });
    } catch (error) {
      console.error('Get product detail error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load product details');
    }
  }
);

router.post(
  '/products',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createProductSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid product data');
        return;
      }

      const result = await createProduct(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.status(201).json({ success: true, product: result.product });
    } catch (error) {
      console.error('Create product error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to create product');
    }
  }
);

router.patch(
  '/products/:id',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }

      const parsed = updateProductSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid product update');
        return;
      }

      const result = await updateProduct(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.json({ success: true, product: result.product });
    } catch (error) {
      console.error('Update product error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update product');
    }
  }
);

router.post(
  '/products/:id/archive',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }
      const result = await setProductStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'archived',
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, product: result.product });
    } catch (error) {
      console.error('Archive product error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to archive product');
    }
  }
);

router.post(
  '/products/:id/restore',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }
      const result = await setProductStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'active',
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, product: result.product });
    } catch (error) {
      console.error('Restore product error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to restore product');
    }
  }
);

router.delete(
  '/products/:id',
  requireAuth,
  requireOwner,
  requirePermission('products:manage'),
  (_req, res) => {
    sendError(
      res,
      405,
      'ARCHIVE_ONLY',
      'Permanent deletion of products is disabled to preserve historical invoices and inventory records. Archive the product instead.'
    );
  }
);

export default router;
