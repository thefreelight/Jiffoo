import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { apiClient, cartApi, productsApi } from '@/lib/api';
import type { Cart, CartItem } from 'shared/src/types/cart';
import { getOfflineManager } from '@/lib/pwa/offline-manager';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';
import { useAuthStore } from '@/store/auth';

// Re-export types for convenience
export type { Cart, CartItem };

// Local cart item interface (used for guest cart)
interface LocalCartItem {
  productId: string;
  quantity: number;
  variantId: string;
  // Cached product info for display
  productName?: string;
  variantName?: string;
  productImage?: string;
  price?: number;
  // Only recorded when the product says it is not shipped (a top-up, a
  // membership, a digital card). Unset means "not known", which reads as
  // shipped: a physical product must never lose its address over a missing
  // answer.
  requiresShipping?: false;
}

// What the cart keeps about a product it has just read for a local item.
interface LocalCartProductInfo {
  variantName?: string;
  name: string;
  image: string;
  price: number;
  requiresShipping?: false;
}

/** Read a product detail into what a local cart line keeps. */
const readLocalCartProductInfo = (product: {
  name: string;
  price: number;
  images?: unknown;
  requiresShipping?: boolean;
  variants?: unknown;
}, variantId: string): LocalCartProductInfo => {
  const variant = Array.isArray(product.variants)
    ? product.variants.find(v => v?.id === variantId && v.isActive !== false)
    : undefined;
  const selectedPrice = variant?.salePrice;
  // Handle image, could be string or ProductImage object
  let imageUrl = '';
  if (Array.isArray(product.images) && product.images.length > 0) {
    const firstImage = product.images[0];
    if (typeof firstImage === 'string') {
      imageUrl = firstImage;
    } else if (firstImage && typeof firstImage === 'object' && 'url' in firstImage) {
      imageUrl = (firstImage as { url: string }).url;
    }
  }
  return {
    name: product.name,
    image: imageUrl,
    price: typeof selectedPrice === 'number' && Number.isFinite(selectedPrice) ? selectedPrice : product.price,
    ...(typeof variant?.name === 'string' ? { variantName: variant.name } : {}),
    // Only an explicit "not shipped" is kept. Anything else (true, missing,
    // unreadable) stays unset so the line keeps asking for an address.
    ...(product.requiresShipping === false ? { requiresShipping: false as const } : {}),
  };
};

interface CartState {
  cart: Cart;
  localCart: LocalCartItem[]; // Guest cart (local storage)
  isLoading: boolean;
  error: string | null;
  isOpen: boolean;
}

interface CartActions {
  fetchCart: () => Promise<void>;
  addToCart: (productId: string, quantity: number, variantId: string, productInfo?: LocalCartProductInfo) => Promise<void>;
  updateQuantity: (itemId: string, quantity: number) => Promise<void>;
  removeItem: (itemId: string) => Promise<void>;
  clearCart: () => Promise<void>;
  resetCart: () => void; // Local reset of cart (no API call)
  toggleCart: () => void;
  openCart: () => void;
  closeCart: () => void;
  clearError: () => void;
  // Guest cart related
  mergeGuestCart: () => Promise<boolean>; // Move the guest cart to the account after login; false when items were left behind
  isLoggedIn: () => boolean; // Check if logged in
  // Background sync related
  processSyncQueue: () => Promise<void>; // Process pending sync operations
  setupBackgroundSync: () => void; // Setup background sync listeners
  // Discount related
  applyDiscount: (code: string) => Promise<void>;
  removeDiscount: (code: string) => Promise<void>;
}

const initialCart: Cart = {
  id: '',
  userId: '',
  items: [],
  total: 0,
  itemCount: 0,
  subtotal: 0,
  tax: 0,
  shipping: 0,
  discount: 0,
  status: 'ACTIVE',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// Convert local cart to display format Cart
const localCartToDisplayCart = (localCart: LocalCartItem[]): Cart => {
  const items: CartItem[] = localCart.map((item, index) => ({
    id: `local-${index}`, // Local ID
    productId: item.productId,
    productName: item.productName || 'Loading...',
    productImage: item.productImage || '',
    price: item.price || 0,
    quantity: item.quantity,
    variantId: item.variantId || '',
    variantName: item.variantName,
    // Unset reads as shipped, the same rule the checkout page applies.
    requiresShipping: item.requiresShipping !== false,
    maxQuantity: 99,
    subtotal: (item.price || 0) * item.quantity,
  }));

  const subtotal = items.reduce((sum, item) => sum + item.subtotal, 0);

  return {
    id: '',
    userId: '',
    items,
    total: subtotal,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal,
    tax: 0,
    shipping: 0,
    discount: 0,
    status: 'ACTIVE',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
};

type CartStoreGet = () => CartState & CartActions;
type CartStoreSet = (partial: Partial<CartState & CartActions>) => void;

// Whether a cart request went through. The client answers a failed request with a result instead of
// throwing, and the native cores answer the batch route with 405, so a resolved call proves nothing.
const cartRequestWentThrough = (request: Promise<{ success?: boolean }>) =>
  request.then(
    (response) => response?.success === true,
    () => false,
  );

// Move the guest's items to the signed-in account's cart. An item that could not be moved stays in the
// guest cart, so a failed request never costs the shopper what they picked. False when items were left
// behind.
async function moveGuestCart(get: CartStoreGet, set: CartStoreSet): Promise<boolean> {
  // Not signed in (yet): nothing can be moved, and the guest cart is what is shown
  if (!get().isLoggedIn()) {
    set({ cart: localCartToDisplayCart(get().localCart), isLoading: false });
    return true;
  }

  const { localCart } = get();

  if (localCart.length === 0) {
    console.debug('No local cart items to merge');
    // Fetch user cart directly
    await get().fetchCart();
    return true;
  }

  console.log('🔄 Merging guest cart:', localCart.length, 'items');
  set({ isLoading: true, error: null });

  // Skip items without valid SKU
  const items = localCart.filter(item => {
    if (!item.variantId) {
      console.warn('Skipping guest cart item without SKU:', item.productId);
      return false;
    }
    return true;
  });

  let leftBehind: LocalCartItem[];
  try {
    // Batch add first for efficiency, one by one when the batch route did not take them
    const batchWentThrough = await cartRequestWentThrough(
      cartApi.batchAddToCart(
        items.map(item => ({
          productId: item.productId,
          quantity: item.quantity,
          variantId: item.variantId,
        }))
      ),
    );

    leftBehind = [];
    if (!batchWentThrough) {
      console.warn('Batch add failed, falling back to individual adds');
      for (const item of items) {
        const wentThrough = await cartRequestWentThrough(
          cartApi.addToCart(item.productId, item.quantity, item.variantId),
        );
        if (wentThrough) {
          continue;
        }
        console.warn('Failed to merge cart item:', item.productId);
        leftBehind.push(item);
      }
    }
  } catch (error: unknown) {
    // Nothing was moved for certain: leave the guest cart as it is
    console.warn('Guest cart could not be merged:', error);
    await get().fetchCart();
    set({
      isLoading: false,
      error: (error as { message?: string }).message || 'Failed to merge cart',
    });
    return false;
  }

  // Get merged cart
  await get().fetchCart();

  // Only the items that reached the account leave the guest cart (set after the fetch, which clears the error)
  set(
    leftBehind.length === 0
      ? { localCart: [], error: null }
      : {
          localCart: leftBehind,
          error: 'Some items could not be moved to your cart. Please add them again.',
        },
  );

  console.log(
    leftBehind.length === 0
      ? '✅ Guest cart merged successfully'
      : `Guest cart merged, ${leftBehind.length} items left behind`,
  );
  return leftBehind.length === 0;
}

// One guest-cart merge at a time: the sign-in flow and a page that waits for it may both ask.
let guestCartMerge: Promise<boolean> | null = null;

export const useCartStore = create<CartState & CartActions>()(
  persist(
    (set, get) => ({
      // State
      cart: initialCart,
      localCart: [], // Guest cart
      isLoading: false,
      error: null,
      isOpen: false,

      // Check if logged in — as the client sees it: this host's own token, or the one a sibling subdomain's
      // sign-in left in the family cookie
      isLoggedIn: () => {
        if (typeof window === 'undefined') return false;
        return isSelfHostedShop() ? useAuthStore.getState().isAuthenticated : Boolean(apiClient.getToken());
      },

      // Actions
      fetchCart: async () => {
        const { isLoggedIn, localCart } = get();

        // Use local cart when not logged in
        if (!isLoggedIn()) {
          console.debug('No auth token, using local cart');
          set({
            cart: localCartToDisplayCart(localCart),
            isLoading: false
          });
          return;
        }

        // Fetch cart from server when logged in
        try {
          set({ isLoading: true, error: null });
          const response = await cartApi.getCart();

          if (response.success && response.data) {
            set({
              cart: response.data as Cart,
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to fetch cart');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to fetch cart',
          });
        }
      },

      addToCart: async (productId: string, quantity: number, variantId: string, productInfo?: LocalCartProductInfo) => {
        const { isLoggedIn, localCart } = get();

        // Add to local cart when not logged in
        if (!isLoggedIn()) {
          try {
            set({ isLoading: true, error: null });

            // Check if already exists
            const existingIndex = localCart.findIndex(
              item => item.productId === productId && item.variantId === variantId
            );

            let newLocalCart: LocalCartItem[];
            if (existingIndex >= 0) {
              // Update quantity
              newLocalCart = [...localCart];
              newLocalCart[existingIndex] = {
                ...newLocalCart[existingIndex],
                quantity: newLocalCart[existingIndex].quantity + quantity,
              };
            } else {
              // Fetch product info if not provided
              let info = productInfo;
              if (!info) {
                try {
                  const productResponse = await productsApi.getProduct(productId);
                  if (productResponse.success && productResponse.data) {
                    info = readLocalCartProductInfo(productResponse.data, variantId);
                  }
                } catch (e) {
                  console.warn('Failed to fetch product info for local cart:', e);
                }
              }

              // Add new product
              newLocalCart = [...localCart, {
                productId,
                quantity,
                variantId,
                productName: info?.name,
                productImage: info?.image,
                price: info?.price,
                variantName: info?.variantName,
                ...(info?.requiresShipping === false ? { requiresShipping: false as const } : {}),
              }];
            }

            set({
              localCart: newLocalCart,
              cart: localCartToDisplayCart(newLocalCart),
              isLoading: false,
              error: null,
              isOpen: true,
            });

            console.log('✅ Added to local cart (guest mode):', { productId, quantity });
          } catch (error: unknown) {
            set({
              isLoading: false,
              error: (error as { message?: string }).message || 'Failed to add to cart',
            });
            throw error;
          }
          return;
        }

        // When logged in, check online status
        const offlineManager = getOfflineManager();
        const isOnline = offlineManager.isOnline();

        // If offline, queue for background sync
        if (!isOnline) {
          try {
            set({ isLoading: true, error: null });

            // Queue for background sync
            offlineManager.queueForSync('add', {
              productId,
              quantity,
              variantId,
            });

            // Optimistically update local cart for immediate feedback
            const existingIndex = localCart.findIndex(
              item => item.productId === productId && item.variantId === variantId
            );

            let newLocalCart: LocalCartItem[];
            if (existingIndex >= 0) {
              newLocalCart = [...localCart];
              newLocalCart[existingIndex] = {
                ...newLocalCart[existingIndex],
                quantity: newLocalCart[existingIndex].quantity + quantity,
              };
            } else {
              // Fetch product info if not provided
              let info = productInfo;
              if (!info) {
                try {
                  const productResponse = await productsApi.getProduct(productId);
                  if (productResponse.success && productResponse.data) {
                    info = readLocalCartProductInfo(productResponse.data, variantId);
                  }
                } catch (e) {
                  console.warn('Failed to fetch product info:', e);
                }
              }

              newLocalCart = [...localCart, {
                productId,
                quantity,
                variantId,
                productName: info?.name,
                productImage: info?.image,
                price: info?.price,
                variantName: info?.variantName,
                ...(info?.requiresShipping === false ? { requiresShipping: false as const } : {}),
              }];
            }

            set({
              localCart: newLocalCart,
              cart: localCartToDisplayCart(newLocalCart),
              isLoading: false,
              error: null,
              isOpen: true,
            });

            console.log('📴 Added to cart offline, queued for sync:', { productId, quantity });
          } catch (error: unknown) {
            set({
              isLoading: false,
              error: (error as { message?: string }).message || 'Failed to add to cart',
            });
            throw error;
          }
          return;
        }

        // Call API when online and logged in
        try {
          set({ isLoading: true, error: null });
          const response = await cartApi.addToCart(productId, quantity, variantId);

          if (response.success && response.data) {
            set({
              cart: response.data as Cart,
              isLoading: false,
              error: null,
              isOpen: true,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to add to cart');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to add to cart',
          });
          throw error;
        }
      },

      updateQuantity: async (itemId: string, quantity: number) => {
        const { isLoggedIn, localCart } = get();

        // Update local cart when not logged in
        if (!isLoggedIn()) {
          if (quantity <= 0) {
            await get().removeItem(itemId);
            return;
          }

          // itemId format: local-{index}
          const index = parseInt(itemId.replace('local-', ''), 10);
          if (!isNaN(index) && index >= 0 && index < localCart.length) {
            const newLocalCart = [...localCart];
            newLocalCart[index] = { ...newLocalCart[index], quantity };
            set({
              localCart: newLocalCart,
              cart: localCartToDisplayCart(newLocalCart),
            });
          }
          return;
        }

        // When logged in, check online status
        const offlineManager = getOfflineManager();
        const isOnline = offlineManager.isOnline();

        // If offline, queue for background sync
        if (!isOnline) {
          try {
            set({ isLoading: true, error: null });

            if (quantity <= 0) {
              await get().removeItem(itemId);
              return;
            }

            // Queue for background sync
            offlineManager.queueForSync('update', {
              itemId,
              quantity,
            });

            // Optimistically update local cart
            const index = parseInt(itemId.replace('local-', ''), 10);
            if (!isNaN(index) && index >= 0 && index < localCart.length) {
              const newLocalCart = [...localCart];
              newLocalCart[index] = { ...newLocalCart[index], quantity };
              set({
                localCart: newLocalCart,
                cart: localCartToDisplayCart(newLocalCart),
                isLoading: false,
              });
            } else {
              set({ isLoading: false });
            }

            console.log('📴 Updated cart offline, queued for sync:', { itemId, quantity });
          } catch (error: unknown) {
            set({
              isLoading: false,
              error: (error as { message?: string }).message || 'Failed to update cart',
            });
            throw error;
          }
          return;
        }

        // Call API when online and logged in
        try {
          set({ isLoading: true, error: null });

          if (quantity <= 0) {
            await get().removeItem(itemId);
            return;
          }

          const response = await cartApi.updateCartItem(itemId, quantity);

          if (response.success && response.data) {
            set({
              cart: response.data as Cart,
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to update cart');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to update cart',
          });
          throw error;
        }
      },

      removeItem: async (itemId: string) => {
        const { isLoggedIn, localCart } = get();

        // Remove from local cart when not logged in
        if (!isLoggedIn()) {
          const index = parseInt(itemId.replace('local-', ''), 10);
          if (!isNaN(index) && index >= 0 && index < localCart.length) {
            const newLocalCart = localCart.filter((_, i) => i !== index);
            set({
              localCart: newLocalCart,
              cart: localCartToDisplayCart(newLocalCart),
            });
          }
          return;
        }

        // When logged in, check online status
        const offlineManager = getOfflineManager();
        const isOnline = offlineManager.isOnline();

        // If offline, queue for background sync
        if (!isOnline) {
          try {
            set({ isLoading: true, error: null });

            // Queue for background sync
            offlineManager.queueForSync('remove', {
              itemId,
            });

            // Optimistically update local cart
            const index = parseInt(itemId.replace('local-', ''), 10);
            if (!isNaN(index) && index >= 0 && index < localCart.length) {
              const newLocalCart = localCart.filter((_, i) => i !== index);
              set({
                localCart: newLocalCart,
                cart: localCartToDisplayCart(newLocalCart),
                isLoading: false,
              });
            } else {
              set({ isLoading: false });
            }

            console.log('📴 Removed item offline, queued for sync:', { itemId });
          } catch (error: unknown) {
            set({
              isLoading: false,
              error: (error as { message?: string }).message || 'Failed to remove item',
            });
            throw error;
          }
          return;
        }

        // Call API when online and logged in
        try {
          set({ isLoading: true, error: null });
          const response = await cartApi.removeFromCart(itemId);

          if (response.success && response.data) {
            set({
              cart: response.data as Cart,
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to remove item');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to remove item',
          });
          throw error;
        }
      },

      clearCart: async () => {
        const { isLoggedIn } = get();

        // Clear local cart when not logged in
        if (!isLoggedIn()) {
          set({
            localCart: [],
            cart: initialCart,
          });
          return;
        }

        // When logged in, check online status
        const offlineManager = getOfflineManager();
        const isOnline = offlineManager.isOnline();

        // If offline, queue for background sync
        if (!isOnline) {
          try {
            set({ isLoading: true, error: null });

            // Queue for background sync
            offlineManager.queueForSync('clear');

            // Optimistically update local cart
            set({
              localCart: [],
              cart: initialCart,
              isLoading: false,
            });

            console.log('📴 Cleared cart offline, queued for sync');
          } catch (error: unknown) {
            set({
              isLoading: false,
              error: (error as { message?: string }).message || 'Failed to clear cart',
            });
            throw error;
          }
          return;
        }

        // Call API when online and logged in
        try {
          set({ isLoading: true, error: null });
          const response = await cartApi.clearCart();

          if (response.success) {
            set({
              cart: initialCart,
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to clear cart');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to clear cart',
          });
          throw error;
        }
      },

      // Merge guest cart into user cart after login
      mergeGuestCart: () => {
        if (guestCartMerge) {
          return guestCartMerge;
        }

        guestCartMerge = moveGuestCart(get, set).finally(() => {
          guestCartMerge = null;
        });
        return guestCartMerge;
      },

      // Local reset of cart (for tenant switching, no API call)
      resetCart: () => {
        set({
          cart: initialCart,
          localCart: [],
          isLoading: false,
          error: null,
          isOpen: false,
        });
      },

      toggleCart: () => {
        set((state) => ({ isOpen: !state.isOpen }));
      },

      openCart: () => {
        set({ isOpen: true });
      },

      closeCart: () => {
        set({ isOpen: false });
      },

      clearError: () => {
        set({ error: null });
      },

      // Process background sync queue
      processSyncQueue: async () => {
        const { isLoggedIn } = get();

        if (!isLoggedIn()) {
          return;
        }

        const offlineManager = getOfflineManager();
        const syncQueue = offlineManager.getCartSyncQueue();

        if (syncQueue.length === 0) {
          return;
        }

        console.log(`🔄 Processing ${syncQueue.length} queued cart operations`);

        try {
          // Process each queued operation
          for (const item of syncQueue) {
            try {
              switch (item.operation) {
                case 'add':
                  if (item.productId && item.quantity) {
                    await cartApi.addToCart(item.productId, item.quantity, item.variantId || '');
                  }
                  break;
                case 'update':
                  if (item.itemId && item.quantity) {
                    await cartApi.updateCartItem(item.itemId, item.quantity);
                  }
                  break;
                case 'remove':
                  if (item.itemId) {
                    await cartApi.removeFromCart(item.itemId);
                  }
                  break;
                case 'clear':
                  await cartApi.clearCart();
                  break;
              }
            } catch (error) {
              console.warn(`Failed to sync cart operation ${item.operation}:`, error);
            }
          }

          // Clear the queue after processing
          offlineManager.clearCartSyncQueue();

          // Refresh cart from server
          await get().fetchCart();

          console.log('✅ Cart sync completed successfully');
        } catch (error: unknown) {
          console.error('Cart sync error:', error);
        }
      },

      // Setup background sync listeners
      setupBackgroundSync: () => {
        if (typeof window === 'undefined') return;

        const offlineManager = getOfflineManager();

        // Listen for online events to process sync queue
        offlineManager.onStatusChange(async (isOnline) => {
          if (isOnline && get().isLoggedIn()) {
            console.log('🌐 Back online, processing cart sync queue...');
            await get().processSyncQueue();
          }
        });

        // Listen for service worker sync events
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.addEventListener('message', async (event) => {
            if (event.data?.type === 'BACKGROUND_SYNC_COMPLETE') {
              console.log('🔄 Background sync completed, refreshing cart...');
              await get().processSyncQueue();
            }
          });
        }

        console.log('✅ Background sync listeners setup complete');
      },

      // Apply discount code to cart
      applyDiscount: async (code: string) => {
        const { isLoggedIn } = get();

        // Discount codes only work for logged-in users
        if (!isLoggedIn()) {
          set({
            error: 'Please log in to apply discount codes',
          });
          throw new Error('Please log in to apply discount codes');
        }

        try {
          set({ isLoading: true, error: null });
          const response = await cartApi.applyDiscount(code);

          if (response.success && response.data) {
            set({
              cart: response.data as unknown as Cart,
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to apply discount code');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to apply discount code',
          });
          throw error;
        }
      },

      // Remove discount code from cart
      removeDiscount: async (code: string) => {
        const { isLoggedIn } = get();

        // Discount codes only work for logged-in users
        if (!isLoggedIn()) {
          return;
        }

        try {
          set({ isLoading: true, error: null });
          const response = await cartApi.removeDiscount(code);

          if (response.success && response.data) {
            set({
              cart: response.data as unknown as Cart,
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to remove discount code');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to remove discount code',
          });
          throw error;
        }
      },
    }),
    {
      name: 'cart-storage',
      partialize: (state) => ({
        cart: state.cart,
        localCart: state.localCart, // Persist local cart
      }),
    }
  )
);
